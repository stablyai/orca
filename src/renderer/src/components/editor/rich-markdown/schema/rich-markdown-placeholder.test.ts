// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { closeHistory, redoDepth, undoDepth } from '@tiptap/pm/history'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'

it('undoes and redoes a block started at the end of a note', () => {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: createRichMarkdownExtensions({
      codec: createRichMarkdownEditorCodec(),
      includePlaceholder: true
    }),
    content: 'Last line',
    contentType: 'markdown'
  })
  const note = 'doc(paragraph("Last line"))'
  const list = 'doc(paragraph("Last line"), bulletList(listItem(paragraph)), paragraph)'
  const toggle =
    'doc(paragraph("Last line"), details(detailsSummary, detailsContent(paragraph)), paragraph)'

  editor.commands.focus('end')
  editor.commands.splitBlock()
  editor.view.dispatch(closeHistory(editor.state.tr))
  editor.commands.toggleBulletList()
  expect(editor.state.doc.toString()).toBe(list)
  while (undoDepth(editor.state) > 0) {
    editor.commands.undo()
  }
  expect(editor.state.doc.toString()).toBe(note)

  editor.chain().splitBlock().setDetails().run()
  editor.commands.undo()
  expect(editor.state.doc.toString()).toBe(note)
  while (redoDepth(editor.state) > 0) {
    editor.commands.redo()
  }
  expect(editor.state.doc.toString()).toBe(toggle)
  editor.destroy()
})
