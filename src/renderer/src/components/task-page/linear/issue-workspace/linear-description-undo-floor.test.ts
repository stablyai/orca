// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { undoDepth } from '@tiptap/pm/history'
import { expect, it } from 'vitest'
import { replaceChangedRichMarkdown } from '@/components/editor/rich-markdown/document/rich-markdown-changed-ranges'
import { createRichMarkdownEditorCodec } from '@/components/editor/rich-markdown/document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '@/components/editor/rich-markdown/schema/rich-markdown-extensions'
import {
  LinearDescriptionUndoFloor,
  setLinearDescriptionUndoFloor
} from './linear-description-undo-floor'

it('undoes later typing but never a discard that would take newer text with it', () => {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [
      ...createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
      LinearDescriptionUndoFloor
    ],
    content: 'one\n\ntwo',
    contentType: 'markdown'
  })
  editor.view.dispatch(editor.state.tr.insertText('mine ', 1))
  replaceChangedRichMarkdown(editor, 'one, theirs', { asUndoStep: true })
  const depth = undoDepth(editor.state)
  editor.view.dispatch(editor.state.tr.insertText('later ', 1))
  setLinearDescriptionUndoFloor(editor, depth)

  editor.commands.undo()
  expect(editor.getMarkdown()).toBe('one, theirs')
  editor.commands.undo()
  expect(editor.getMarkdown()).toBe('one, theirs')
  editor.commands.redo()
  expect(editor.getMarkdown()).toBe('later one, theirs')
  editor.destroy()
})
