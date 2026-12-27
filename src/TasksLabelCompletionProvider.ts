import * as vscode from 'vscode';
import { TasksLabelDefinitionProvider } from './TasksLabelDefinitionProvider';
import { isTaskReferenceStart, taskLabelInsertText } from './taskLabels';

export class TasksLabelCompletionProvider
implements vscode.CompletionItemProvider
{
	regDisposables: vscode.Disposable[] = [];
	private _definition: TasksLabelDefinitionProvider;

	constructor (definition: TasksLabelDefinitionProvider) {
		this._definition = definition;

		this.regDisposables.push(
			vscode.languages.registerCompletionItemProvider(
				{ scheme: 'file', language: 'jsonc' },
				this,
				"\""
			));
	}

	provideCompletionItems(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
		context: vscode.CompletionContext
	): vscode.ProviderResult<
        vscode.CompletionList<vscode.CompletionItem> | vscode.CompletionItem[]
    >
	{
		const offset = document.offsetAt(position);
		if (!isTaskReferenceStart(document.getText(), offset)) {
			return undefined;
		}

		const items = Array<vscode.CompletionItem>();
		const definitions = this._definition.getDefinedTasks();

		for (const def of definitions) {
			const item = new vscode.CompletionItem(def.label);
			item.insertText = taskLabelInsertText(def.label);
			item.kind = vscode.CompletionItemKind.Method;
			items.push(item);
		}

		return items;
	}
}
