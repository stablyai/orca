// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { replaceChangedRichMarkdown } from './rich-markdown-changed-ranges'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'

function openNote(markdown: string): Editor {
  return new Editor({
    element: document.createElement('div'),
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: markdown,
    contentType: 'markdown'
  })
}

function deleteText(editor: Editor, text: string, deletesBlock = false): void {
  let from = -1
  editor.state.doc.descendants((node, position) => {
    const offset = from < 0 ? (node.text?.indexOf(text) ?? -1) : -1
    from = offset < 0 ? from : position + offset
  })
  const edge = deletesBlock ? 1 : 0
  editor.view.dispatch(editor.state.tr.delete(from - edge, from + text.length + edge))
}

it.each([
  { note: 'alpha bravo charlie', deleted: 'bravo ' },
  { note: 'alpha\n\nbravo\n\ncharlie', deleted: 'bravo', deletesBlock: true }
])('does not put text back twice: $note', ({ note, deleted, deletesBlock }) => {
  const editor = openNote(note)
  deleteText(editor, deleted, deletesBlock)
  replaceChangedRichMarkdown(editor, note)
  editor.commands.undo()
  expect(editor.getMarkdown()).toBe(note)
  editor.destroy()
})

it('still undoes a deletion after the file changed elsewhere', () => {
  const editor = openNote('alpha bravo charlie')
  deleteText(editor, 'bravo ')
  replaceChangedRichMarkdown(editor, 'new\n\nalpha charlie')
  editor.commands.undo()
  expect(editor.getMarkdown()).toBe('new\n\nalpha bravo charlie')
  editor.destroy()
})

it('undoes what was typed here, and nothing else, after the file changed around it', () => {
  const editor = openNote('# Plan\n\n- [ ] one\n- [ ] two\n- [ ] three\n\n## end')
  const { doc } = editor.state
  let endOfTwo = -1
  doc.descendants((node, position) => {
    endOfTwo = node.text === 'two' ? position + node.nodeSize : endOfTwo
  })
  editor.view.dispatch(editor.state.tr.insertText(' mine', endOfTwo))

  const changed = 'added\n\n## Plan\n\n- [x] one\n- [x] two mine\n- [ ] three\n- [ ] four\n\n## end'
  const follow = replaceChangedRichMarkdown(editor, changed)

  expect(editor.getMarkdown()).toBe(changed)
  const caret = follow(endOfTwo + ' mine'.length)
  expect(editor.state.doc.textBetween(caret - 'two mine'.length, caret)).toBe('two mine')
  editor.commands.undo()
  expect(editor.getMarkdown()).toBe(changed.replace(' mine', ''))
  editor.commands.redo()
  expect(editor.getMarkdown()).toBe(changed)
  editor.destroy()
})
