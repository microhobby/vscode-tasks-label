import { getLocation, visit } from 'jsonc-parser';

interface TaskLabel {
	label: string;
	line: number;
	character: number;
	length: number;
}

export function parseTaskLabels(text: string): TaskLabel[] {
	const labels: TaskLabel[] = [];
	// The editor excludes a leading BOM from the first line's columns.
	visit(text.replace(/^\uFEFF/, ''), {
		onLiteralValue(value, _offset, length, line, character, getPath) {
			if (typeof value !== 'string') {
				return;
			}
			const path = getPath();
			if (path[path.length - 1] === 'label') {
				// Keep the raw token length even when escapes are decoded.
				labels.push({ label: value, line, character, length });
			}
		}
	}, { allowTrailingComma: true });
	return labels;
}

export function taskLabelInsertText(label: string): string {
	// The opening quote is already in the document.
	return JSON.stringify(label).slice(1, -1);
}

export function isTaskReferenceStart(text: string, offset: number): boolean {
	const { path, previousNode, isAtPropertyKey } = getLocation(text, offset);
	if (
		isAtPropertyKey || previousNode?.type !== 'string' ||
		previousNode.offset + 1 !== offset
	) {
		return false;
	}

	const key = path[path.length - 1];
	return key === 'dependsOn' || key === 'preLaunchTask' ||
		(typeof key === 'number' && path[path.length - 2] === 'dependsOn');
}
