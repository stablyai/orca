// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { getRichMarkdownSliceSource } from './rich-markdown-clipboard-markdown-text'
import { handleRichMarkdownCut } from './rich-markdown-cut-handler'

let editor: Editor

function openEditor(content: string): void {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content,
    contentType: 'markdown',
    editorProps: {
      clipboardTextSerializer: (slice, view) =>
        getRichMarkdownSliceSource(editor, slice, view.state.selection.$from)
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
  ['nested to outer items', '- a1\n  - b1\n  - b2\n- a2', 'b1', 'a2', '- \n  - b1\n  - b2\n- a2']
])('copies %s as Markdown source', (_name, content, first, last, expected) => {
  openEditor(content)
  editor.commands.setTextSelection({ from: positionOf(first), to: positionOf(last) + last.length })
  expect(copiedText()).toBe(expected)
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
