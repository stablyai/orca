import { Editor } from '@tiptap/core'
import { Selection } from '@tiptap/pm/state'
import { expect, it, onTestFinished } from 'vitest'
import { setRichMarkdownBlockSourceReader } from '../document/rich-markdown-block-source'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import {
  richMarkdownPosToSourceLine,
  sourceLineToRichMarkdownPos
} from './rich-markdown-mode-position'

function createEditor(content: string): Editor {
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content,
    contentType: 'markdown'
  })
  onTestFinished(() => editor.destroy())
  return editor
}

it('keeps a closing fence inside the code block between adjacent headings', () => {
  const editor = createEditor('# One\n```js\na\nb\n```\n# Two')
  expect(sourceLineToRichMarkdownPos(editor, 1)).toBe(1)
  expect(sourceLineToRichMarkdownPos(editor, 6)).toBe(11)
  const end = sourceLineToRichMarkdownPos(editor, 5)
  expect(Selection.near(editor.state.doc.resolve(end)).$head.parent.type.name).toBe('codeBlock')
  expect(end).toBe(9)
  expect(richMarkdownPosToSourceLine(editor, end)).toBe(5)
  expect(richMarkdownPosToSourceLine(editor, 7)).toBe(3)
  expect(sourceLineToRichMarkdownPos(editor, 4)).toBe(8)
  expect(richMarkdownPosToSourceLine(editor, 11)).toBe(6)
})

it('keeps a closing fence in its block when the original source no longer matches', () => {
  const editor = createEditor('```js\na\nb\n```\n# Two')
  setRichMarkdownBlockSourceReader(editor, () => '')
  expect(sourceLineToRichMarkdownPos(editor, 4)).toBe(4)
})

it('maps the middle of a fence and a list within their block bounds', () => {
  const fence = createEditor('```\nalpha\nbeta\ngamma\n```')
  expect(sourceLineToRichMarkdownPos(fence, 3)).toBe(9)
  expect(richMarkdownPosToSourceLine(fence, 9)).toBe(3)
  const list = createEditor('- one\n- two\n- six')
  expect(sourceLineToRichMarkdownPos(list, 2)).toBe(12)
  expect(richMarkdownPosToSourceLine(list, 12)).toBe(2)
})
