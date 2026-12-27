// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { getRichMarkdownSliceSource } from './rich-markdown-clipboard-markdown-text'
import { handleRichMarkdownCut } from './rich-markdown-cut-handler'
import { handleRichMarkdownPasteAdmission } from './rich-markdown-paste-admission'

let editor: Editor

function openEditor(content: string): void {
  const codec = createRichMarkdownEditorCodec()
  editor = new Editor({
    element: document.body.appendChild(document.createElement('div')),
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(content, codec),
    contentType: 'markdown',
    editorProps: {
      clipboardTextSerializer: (slice, view) =>
        getRichMarkdownSliceSource(editor, slice, view.state.selection.$from),
      handleDOMEvents: {
        paste: (view, event) =>
          handleRichMarkdownPasteAdmission({ editor, event, view, filePath: '', worktreeId: null })
      }
    }
  })
}

function positionOf(text: string): number {
  let position = -1
  editor.state.doc.descendants((node, pos) => {
    const index = node.text?.indexOf(text) ?? -1
    if (position === -1 && index !== -1) {
      position = pos + index
    }
  })
  expect(position).not.toBe(-1)
  return position
}

function copiedText(): string {
  return editor.view.serializeForClipboard(editor.state.selection.content()).text
}

afterEach(() => editor.destroy())

const MIXED =
  '# Title\n\nA **bold** word, `npm run a_b` and a [link](https://a.b/c).\n\n- one\n- two'

it.each([
  ['blocks', MIXED, 'Title', 'two', MIXED],
  ['part of a heading', MIXED, 'itle', 'itle', 'itle'],
  ['a command', MIXED, 'npm', 'a_b', 'npm run a_b'],
  ['a word with underscores', 'a snake_case_name b', 'snake', 'case_', 'snake_case_'],
  ['part of a code block', '```ts\nif (a < b_c) {}\n```', 'a <', 'b_c', 'a < b_c'],
  ['mixed formatting', MIXED, 'bold', 'a_b', '**bold** word, `npm run a_b`'],
  ['quoted lines', '> a1\n>\n> a2\n>\n> a3', 'a1', 'a2', '> a1\n>\n> a2'],
  ['later numbered items', '5. a1\n6. a2\n7. a3', 'a2', 'a3', '6. a2\n7. a3'],
  ['tasks', '- [ ] a1\n- [x] a2\n- [ ] a3', 'a1', 'a2', '- [ ] a1\n- [x] a2'],
  ['nested items', '- a1\n  - b1\n  - b2\n- a2', 'b1', 'b2', '- b1\n- b2'],
  ['nested to outer items', '- a1\n  - b1\n  - b2\n- a2', 'b1', 'a2', '- \n  - b1\n  - b2\n- a2'],
  ['a bare URL', 'See https://a.b/c_d?x=1&y=2 for "https://a.b/e".', 'See', '".'],
  ['a URL before CJK prose', '**看** https://a.b/c_d。然后', '看', '然后'],
  ['an email address', '**Mail** user@host.com now', 'Mail', 'now'],
  ['a path beside code', 'Log C:\\Users\\my_dir\\x.log `C:\\\\a` end', 'Log', 'end'],
  ['an SSH clone URL', '**Clone** git@github.com:org/repo.git now', 'Clone', 'now'],
  ['arrows and comparisons', '**If** a <= b => Map<string, number> -> c', 'If', 'c'],
  [
    'text like an HTML tag',
    '**Use** Promise&lt;void&gt; now',
    'Use',
    'now',
    '**Use** Promise&lt;void> now'
  ],
  ['names beside "]:"', '**Log** [INFO]: my_var\n\nfoo_bar', 'Log', 'foo_bar'],
  [
    'a URL beside a definition',
    '**Log** https://a.b/c_d/_e\n\n\\[INFO\\]: my_var',
    'Log',
    'my_var'
  ],
  ['a URL with an asterisk', '**See** [https://a.b/c*d](https://a.b/c*d) now', 'See', 'now'],
  ['a plain URL with an asterisk', 'See https://a.b/c*d now', 'See', 'now'],
  ['a lone asterisk', '**Set** a_b to 2 * 3 in ~/c_d', 'Set', 'c_d'],
  ['plain paragraphs', 'a -> b_c\n\n&lt;b> *d', 'a', 'd', 'a -> b_c\n\n<b> *d'],
  ['a link glued to text', '[https://a.b/c](https://a.b/c)def x', 'https', 'x'],
  ['a link shown as code', '[`https://a.b/c`](https://a.b/c) x', 'https', 'x']
])('copies %s as Markdown source', (_name, content, first, last, expected = content) => {
  openEditor(content)
  editor.commands.setTextSelection({ from: positionOf(first), to: positionOf(last) + last.length })
  expect(copiedText()).toBe(expected)
})

it('copies one selected cell as its content', () => {
  openEditor('| a |\n| --- |\n| `npm run a_b` |')
  const cell = positionOf('npm') - 2
  editor.view.dispatch(
    editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cell, cell))
  )
  expect(copiedText()).toBe('npm run a_b')
})

it('copies selected cells as a table', () => {
  openEditor('| a | b |\n| --- | --- |\n| c1 | c2 |\n| d1 | d2 |')
  const [from, to] = ['a', 'c1'].map((text) => positionOf(text) - 2)
  editor.view.dispatch(
    editor.state.tr.setSelection(CellSelection.create(editor.state.doc, from, to))
  )
  expect(copiedText()).toBe('| a   |\n| --- |\n| c1  |')
})

it.each([
  ['1. a1\n2. a2\n3. a3', 'a2', '2. a2'],
  ['> a1\n>\n> a2', 'a2', '> a2']
])('cuts the block at the caret in %j as Markdown source', (content, text, expected) => {
  openEditor(content)
  editor.commands.setTextSelection(positionOf(text))
  const clipboardData = new DataTransfer()
  handleRichMarkdownCut(editor.view, new ClipboardEvent('cut', { clipboardData }))
  expect(clipboardData.getData('text/plain')).toBe(expected)
})

function pasteOverEverything(data: Record<string, string>): string {
  editor.view.focus()
  editor.commands.selectAll()
  const clipboardData = new DataTransfer()
  for (const [type, value] of Object.entries(data)) {
    clipboardData.setData(type, value)
  }
  editor.view.dom.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
  )
  return editor.getMarkdown()
}

it('pastes a large copy as visible text', async () => {
  const link = `[link](https://a.b/${'c'.repeat(70_000)})`
  openEditor(`## Title\n\nUse **bold**\\\nand [[notes/plan]] ${link}`)
  editor.commands.selectAll()
  const { dom, text } = editor.view.serializeForClipboard(editor.state.selection.content())
  editor.commands.setContent('')
  const pasted = new Promise((resolve) => editor.once('update', resolve))
  pasteOverEverything({ 'text/html': dom.innerHTML, 'text/plain': text })
  await pasted
  expect(editor.getText()).toBe('Title\n\nUse bold\nand notes/plan link')
})

it.each([
  ['blocks', MIXED, 'Title\n\nA bold word, npm run a_b and a link.\n\none\n\ntwo'],
  ['a numbered list', '1. a **b**\n2. c', 'a b\n\nc'],
  ['hard breaks and doc links', '**a**\\\nb [[notes/plan]]', 'a\n\nb notes/plan']
])('pastes copied %s as visible text when only plain text is used', (_name, content, visible) => {
  openEditor(content)
  editor.commands.selectAll()
  // Windows clipboards return CRLF.
  pasteOverEverything({ 'text/plain': copiedText().replaceAll('\n', '\r\n') })
  expect(editor.getText().trim()).toBe(visible)
})
