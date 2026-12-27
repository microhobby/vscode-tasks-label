import * as vscode from 'vscode';
import * as fs from 'fs';
import * as Path from 'path';
import * as JSONC from 'jsonc-parser';
import { getLocation, type JSONScanner } from 'jsonc-parser';
import { parseTaskLabels } from './taskLabels';

interface Task {
	label: string;
	line: number;
	location?: vscode.Location;
	references?: vscode.Location[];
}

export class TasksLabelDefinitionProvider implements
	vscode.DefinitionProvider,
	vscode.CodeLensProvider,
	vscode.ReferenceProvider
{
	regDisposables: vscode.Disposable[] = [];
	diagnostics: vscode.DiagnosticCollection;
	references: Task[] = [];

	constructor () {
		this.diagnostics =
			vscode.languages.createDiagnosticCollection("tasksLabel");

		this.regDisposables.push(vscode.languages.registerDefinitionProvider(
			{ scheme: 'file', language: 'jsonc' },
			this
		));

		this.regDisposables.push(vscode.languages.registerDefinitionProvider(
			{ scheme: 'file', language: 'json' },
			this
		));

		this._parseTasks();
		this._runDiagnosticsForAllOpenedFiles();

		// run diagnostic for when user open a new jsonc file
		this.regDisposables.push(
			vscode.workspace.onDidOpenTextDocument(document => {
				if (this._shouldRefreshIndex(document)) {
					this._parseTasks();
					this._checkIfDependsOnAreDefined(document);
				}
			})
		);

		// Re-index on save so reference counts stay in sync
		this.regDisposables.push(
			vscode.workspace.onDidSaveTextDocument(document => {
				if (this._shouldRefreshIndex(document)) {
					this._parseTasks();
					this._checkIfDependsOnAreDefined(document);
				}
			})
		);

		this.regDisposables.push(
			vscode.workspace.onDidChangeConfiguration(ev => {
				if (
					ev.affectsConfiguration("tasksLabel.diagnostics") ||
					ev.affectsConfiguration("tasksLabel.includeFiles")
				) {
					this._parseTasks();
					this._runDiagnosticsForAllOpenedFiles();
				}
			})
		);

		// put the codelens on top of the labels
		this.regDisposables.push(
			vscode.languages.registerCodeLensProvider(
				{ scheme: 'file', language: 'json' },
				this
			)
		);

		this.regDisposables.push(
			vscode.languages.registerCodeLensProvider(
				{ scheme: 'file', language: 'jsonc' },
				this
			)
		);

		this.regDisposables.push(
			vscode.languages.registerReferenceProvider(
				{ scheme: 'file', language: 'jsonc' },
				this
			)
		);

		this.regDisposables.push(
			vscode.languages.registerReferenceProvider(
				{ scheme: 'file', language: 'json' },
				this
			)
		);
	}

	private _shouldRefreshIndex(document: vscode.TextDocument): boolean {
		const isJson =
			document.languageId === 'jsonc' ||
			document.languageId === 'json';
		return isJson && this._isTrackedConfigFile(document.fileName);
	}

	private _isTrackedConfigFile(fileName: string): boolean {
		return (
			fileName.endsWith('tasks.json') ||
			fileName.endsWith('launch.json') ||
			this._isIncludeFile(fileName)
		);
	}

	private _isTasksDefinitionFile(fileName: string): boolean {
		return (
			fileName.endsWith('tasks.json') ||
			this._isIncludeFile(fileName)
		);
	}

	private _isTaskLabelDefinition(
		document: vscode.TextDocument,
		position: vscode.Position
	): boolean {
		const offset = document.offsetAt(position);
		const path = getLocation(document.getText(), offset).path;
		return path.length > 0 && path[path.length - 1] === 'label';
	}

	private _addLabelReference(
		labels: Task[],
		labelValue: string,
		fileUri: vscode.Uri,
		document: vscode.TextDocument,
		scanner: JSONScanner
	): void {
		let labelRef = labels.findIndex(obj => obj.label === labelValue);

		if (labelRef === -1) {
			labelRef = labels.push({
				label: labelValue,
				line: scanner.getTokenOffset()
			}) - 1;
		}

		if (labels[labelRef].references === undefined) {
			labels[labelRef].references = [];
		}

		labels[labelRef].references!.push({
			range: new vscode.Range(
				document.positionAt(scanner.getTokenOffset()),
				document.positionAt(
					scanner.getTokenOffset() + scanner.getTokenLength()
				)
			),
			uri: fileUri
		});
	}

	provideReferences(
		document: vscode.TextDocument,
		position: vscode.Position,
		context: vscode.ReferenceContext,
		token: vscode.CancellationToken
	): vscode.ProviderResult<vscode.Location[]> {
		if (!this._isTrackedConfigFile(document.fileName)) {
			return [];
		}

		const quoted = this._getQuotedStringAt(document, position);
		if (quoted === undefined) {
			return [];
		}

		const task = this.references.find(obj => obj.label === quoted.value);
		const references = [...(task?.references ?? [])];

		if (context.includeDeclaration && task?.location !== undefined) {
			references.push(task.location);
		}

		return references;
	}

	private _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
	onDidChangeCodeLenses: vscode.Event<void> =
		this._onDidChangeCodeLenses.event;

	provideCodeLenses(
		document: vscode.TextDocument,
		token: vscode.CancellationToken
	): vscode.ProviderResult<vscode.CodeLens[]> {
		const lens: vscode.CodeLens[] = [];

		if (!this._isTasksDefinitionFile(document.fileName)) {
			return lens;
		}

		for (const ref of this.references) {
			if (ref.location?.uri.fsPath === document.uri.fsPath) {
				lens.push({
					isResolved: true,
					range: new vscode.Range(
						document.positionAt(ref.line),
						document.positionAt(ref.line)
					),
					command: {
						// eslint-disable-next-line max-len
						title: `${ref.references?.length ?? 0} references`,
						command: "editor.action.findReferences",
						arguments: [
							document.uri,
							document.positionAt(ref.line + 1)
						]
					}
				});
			}
		}

		return lens;
	}

	private _getQuotedStringAt(
		document: vscode.TextDocument,
		position: vscode.Position
	): { value: string; range: vscode.Range } | undefined {
		const text = document.getText();
		const offset = document.offsetAt(position);
		const scanner = JSONC.createScanner(text);

		for (
			let tokenCode = scanner.scan();
			tokenCode !== JSONC.SyntaxKind.EOF;
			tokenCode = scanner.scan()
		) {
			const start = scanner.getTokenOffset();
			const end = start + scanner.getTokenLength();

			if (offset >= start && offset < end) {
				if (tokenCode !== JSONC.SyntaxKind.StringLiteral) {
					return undefined;
				}

				const range = new vscode.Range(
					document.positionAt(start),
					document.positionAt(end)
				);
				return { value: scanner.getTokenValue(), range };
			}
		}

		return undefined;
	}

	private _runDiagnosticsForAllOpenedFiles (): void {
		for (const document of vscode.workspace.textDocuments) {
			if (this._shouldRefreshIndex(document)) {
				this._checkIfDependsOnAreDefined(document);
			}
		}
	}

	private _getSettings (
		folder: vscode.WorkspaceFolder
	): string[] {
		const rootPath = folder.uri.fsPath;
		const config = vscode.workspace.getConfiguration(
			"tasksLabel", folder.uri
		);
		const includeFiles = config.get("includeFiles") as string[] ?? [];

		let fileList = [
			".vscode/tasks.json",
			".vscode/launch.json",
			...includeFiles
		].map(relativePath => Path.join(rootPath, relativePath));
		// launch.json may not exist in multiroot workspace
		fileList = fileList.filter(fs.existsSync);

		return fileList;
	}

	private _isIncludeFile(fileName: string): boolean {
		for (const folder of vscode.workspace.workspaceFolders!) {
			const fileList = this._getSettings(folder);

			for (let index = 0; index < fileList.length; index++) {
				const includeFile = fileList[index];
				if (fileName.endsWith(includeFile)) {
					return true;
				}
			}
		}
		return false;
	}

	public getDefinedTasks (): Task[] {
		const labels = Array<Task>();
		for (const folder of vscode.workspace.workspaceFolders!) {
			const fileList = this._getSettings(folder);

			for (const file of fileList) {
				try {
					const text = fs.readFileSync(file, 'utf8');
					labels.push(...parseTaskLabels(text));
				} catch (ex: unknown) {
					console.log(ex);
				}
			}
		}

		return labels;
	}

	private async _parseTasks (): Promise<void> {
		const labels = Array<Task>();

		for (const folder of vscode.workspace.workspaceFolders!) {
			const fileList = this._getSettings(folder);

			for (const file of fileList) {
				const fileUri = vscode.Uri.file(file);
				const document = await vscode.workspace.openTextDocument(
					fileUri
				);
				const scanner = JSONC.createScanner(document.getText());

				let tokenCode = 0;
				while (tokenCode !== JSONC.SyntaxKind.EOF) {
					tokenCode = scanner.scan();

					// is this a label?
					if (
						tokenCode === JSONC.SyntaxKind.StringLiteral &&
						scanner.getTokenValue() === "label"
					) {
						// get the label name
						tokenCode = scanner.scan();

						while (tokenCode !== JSONC.SyntaxKind.EOF) {
							if (tokenCode === JSONC.SyntaxKind.StringLiteral) {
								// get the label value
								const labelValue = scanner.getTokenValue();

								// update or create?
								const labelRef = labels.findIndex(
									obj => obj.label === labelValue
								);

								if (labelRef === -1) {
									// create
									labels.push({
										label: labelValue,
										line: scanner.getTokenOffset(),
										location: new vscode.Location(
											fileUri,
											new vscode.Range(
												document.positionAt(
													scanner.getTokenOffset()
												),
												document.positionAt(
													scanner.getTokenOffset()
													+
													scanner.getTokenLength()
												)
											)
										)
									});
								} else {
									// update
									labels[labelRef].location =
									new vscode.Location(
										fileUri,
										new vscode.Range(
											document.positionAt(
												scanner.getTokenOffset()
											),
											document.positionAt(
												scanner.getTokenOffset()
												+
												scanner.getTokenLength()
											)
										)
									);
									labels[labelRef].line =
										scanner.getTokenOffset();
								}

								break;
							}

							tokenCode = scanner.scan();
						}
					} else if (
						tokenCode === JSONC.SyntaxKind.StringLiteral &&
						scanner.getTokenValue() === "dependsOn"
					) {
						do {
							tokenCode = scanner.scan();

							if (tokenCode === JSONC.SyntaxKind.StringLiteral) {
								this._addLabelReference(
									labels,
									scanner.getTokenValue(),
									fileUri,
									document,
									scanner
								);
							}
						} while (
							tokenCode !== JSONC.SyntaxKind.CloseBracketToken &&
							tokenCode !== JSONC.SyntaxKind.EOF
						);
					} else if (
						tokenCode === JSONC.SyntaxKind.StringLiteral &&
						scanner.getTokenValue() === "preLaunchTask"
					) {
						tokenCode = scanner.scan();

						// Advance to the value token for preLaunchTask
						while (
							tokenCode !== JSONC.SyntaxKind.EOF &&
							tokenCode !== JSONC.SyntaxKind.StringLiteral &&
							tokenCode !== JSONC.SyntaxKind.CommaToken &&
							tokenCode !== JSONC.SyntaxKind.CloseBraceToken
						) {
							tokenCode = scanner.scan();
						}

						if (tokenCode === JSONC.SyntaxKind.StringLiteral) {
							this._addLabelReference(
								labels,
								scanner.getTokenValue(),
								fileUri,
								document,
								scanner
							);
						}
					}
				}
			}
		}
		this.references = labels;
		this._onDidChangeCodeLenses.fire();
	}

	private _checkIfDependsOnAreDefined (document: vscode.TextDocument): void {
		for (const folder of vscode.workspace.workspaceFolders!) {
			const config = vscode.workspace.getConfiguration(
				"tasksLabel", folder.uri
			);
			const diagnosticEnabled = config.get(
				"diagnostics"
			) as boolean ?? false;

			if (diagnosticEnabled) {
				const jsonObj = JSONC.parse(document.getText());
				const _diagnostics: vscode.Diagnostic[] = [];

				// for each task that has dependsOn check the list of labels
				const tasks = jsonObj.tasks ?? [];

				for (const task of tasks) {
					if (
						task.dependsOn !== undefined
						&& task.dependsOn.length > 0
					) {
						for (const label of task.dependsOn) {
							const labels = this.getDefinedTasks().map(
								obj => obj.label
							);

							if (label) {
								// so now we have work to do
								// find out the line where this label is
								const scanner =
									JSONC.createScanner(document.getText());

								// scann the document for all the dependsOn
								let tokenCode = 0;
								while (tokenCode !== JSONC.SyntaxKind.EOF) {
									tokenCode = scanner.scan();

									if (
										tokenCode ===
											JSONC.SyntaxKind.StringLiteral &&
										scanner.getTokenValue() === label
									) {
										if (!labels.includes(label)) {
											// add it to the diagnostics
											_diagnostics.push({
												code: '',
												// eslint-disable-next-line max-len
												message: `Task "${label}" is not defined`,
												range: new vscode.Range(
													document.positionAt(
														scanner.getTokenOffset()
													),
													document.positionAt(
														scanner.getTokenOffset() +
														scanner.getTokenLength()
													)
												),
												severity:
													vscode.DiagnosticSeverity.Error,
												source: 'tasksLabel'
											});
										}
									}
								}
							}
						}
					}
				}

				// done, set it
				this.diagnostics.set(document.uri, _diagnostics);
			} else {
				this.diagnostics.clear();
			}
		}
	}

	provideDefinition(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken
	): vscode.ProviderResult<vscode.LocationLink[] | vscode.Definition>
	{
		if (!this._isTrackedConfigFile(document.fileName)) {
			return undefined;
		}

		if (this._isTaskLabelDefinition(document, position)) {
			return undefined;
		}

		const quoted = this._getQuotedStringAt(document, position);
		if (quoted === undefined) {
			return undefined;
		}

		const files: { path: string; content: string }[] = [];
		const baseIncludeFiles = vscode.workspace.getConfiguration(
			"tasksLabel").get("includeFiles"
		) as string[] ?? [];
		const includeFiles = [".vscode/tasks.json", ...baseIncludeFiles];

		for (const folder of vscode.workspace.workspaceFolders ?? []) {
			const rootPath = folder.uri.fsPath;
			const config = vscode.workspace.getConfiguration(
				"tasksLabel", folder.uri
			);
			const folderIncludeFiles = config.get(
				"includeFiles"
			) as string[] ?? includeFiles;

			const resolvedFiles = [
				".vscode/tasks.json",
				...folderIncludeFiles
			]
				.map(rel => Path.join(rootPath, rel));

			for (const file of resolvedFiles) {
				try {
					const content = fs.readFileSync(file, 'utf8');
					files.push({ path: file, content });
				} catch (ex: unknown) {
					console.log(`Error reading ${file}`, ex);
				}
			}
		}

		for (const file of files) {
			const task = parseTaskLabels(file.content).find(
				def => def.label === quoted.value
			);
			if (task) {
				return [{
					targetUri: vscode.Uri.file(file.path),
					targetRange: new vscode.Range(
						task.line, task.character,
						task.line, task.character + task.length
					),
					originSelectionRange: quoted.range
				}];
			}
		}

		return undefined;
	}
}
