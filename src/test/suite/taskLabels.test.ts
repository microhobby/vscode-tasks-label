import * as assert from 'assert';
import {
	isTaskReferenceStart, parseTaskLabels, taskLabelInsertText
} from '../../taskLabels';

suite('Task labels in JSONC', () => {
	test('reads every label in order without matching comments', () => {
		const text = [
			'{"tasks": [',
			'  {"label":"build","type":"shell"},{"label" : "lint"},',
			'  // "label": "ignored"',
			'  {"label": /* comment */ "build", "args":["label"]},',
			'  {"label":false},{"label":["not a label"]},',
			']}'
		].join('\n');
		assert.deepStrictEqual(
			parseTaskLabels(text).map(task => task.label),
			['build', 'lint', 'build']
		);
	});

	test('keeps the quoted source range of an escaped label', () => {
		const token = '"test \\"dev\\"\\\\path\\u0021"';
		const text = '{"label":/* first\r\nsecond */ ' + token + '}';
		assert.deepStrictEqual(parseTaskLabels(text), [{
			label: 'test "dev"\\path!',
			line: 1,
			character: 'second */ '.length,
			length: token.length
		}]);
	});

	test('uses editor columns for the first line of a UTF-8 BOM file', () => {
		const text = '{"tasks":[{"label":"build","type":"shell"}]}';
		assert.deepStrictEqual(
			parseTaskLabels('\uFEFF' + text), parseTaskLabels(text)
		);
	});

	test('detects references at an opening quote, including line zero', () => {
		for (const text of [
			'{"dependsOn":""}',
			'{"dependsOn":["build", /* next */ ""]}',
			'{"configurations":[{"preLaunchTask": ""}]}'
		]) {
			const offset = text.indexOf('""') + 1;
			assert.ok(isTaskReferenceStart(text, offset));
			assert.ok(isTaskReferenceStart(text.slice(0, offset), offset));
		}
	});

	test('does not suggest labels in comments, keys or other strings', () => {
		for (const text of [
			'{"dependsOn":[/* "" */ "build"]}',
			'{"dependsOn":"build","":1}',
			'{"label":""}',
			'{"preLaunchTask":[""]}'
		]) {
			assert.ok(!isTaskReferenceStart(text, text.indexOf('""') + 1));
		}
	});

	test('round-trips completed labels through the surrounding quotes', () => {
		for (const label of ['build', 'test "dev"\\path', 'tab\tline\n']) {
			const insertText = taskLabelInsertText(label);
			const text = '{"dependsOn":["' + insertText + '"]}';
			assert.strictEqual(JSON.parse(text).dependsOn[0], label);
		}
	});
});
