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

function positionOf(editor: Editor, text: string): number {
  let from = -1
  editor.state.doc.descendants((node, position) => {
    const offset = from < 0 ? (node.text?.indexOf(text) ?? -1) : -1
    from = offset < 0 ? from : position + offset
  })
  return from
}

function deleteText(editor: Editor, text: string, deletesBlock = false): void {
  const from = positionOf(editor, text)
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

it.each([
  'rewritten sentence\n\none bravo two\n\nend',
  'alpha charlie\n\nfirst bravo second\n\nend'
])('neither loses nor repeats moved text when one end of the move was rewritten: %s', (changed) => {
  const editor = openNote('alpha bravo charlie\n\none two\n\nend')
  const from = positionOf(editor, 'bravo ')
  const { tr } = editor.state
  tr.insertText('bravo ', positionOf(editor, 'two')).delete(from, from + 'bravo '.length)
  editor.view.dispatch(tr)
  replaceChangedRichMarkdown(editor, changed)
  editor.commands.undo()
  expect(editor.getMarkdown()).toBe(changed)
  editor.destroy()
})

it('does not take back a newer link inside text whose link was removed here', () => {
  const editor = openNote('see [the old phrase](http://a.com) end')
  const from = positionOf(editor, 'the old phrase')
  const to = from + 'the old phrase'.length
  editor.view.dispatch(editor.state.tr.removeMark(from, to, editor.schema.marks.link))
  const changed = 'see the [old](http://b.com) phrase end'
  replaceChangedRichMarkdown(editor, changed)
  editor.commands.undo()
  expect(editor.getMarkdown()).toBe(changed)
  editor.destroy()
})

it('does not take back a newer heading level', () => {
  const editor = openNote('top\n\n# title\n\nend')
  const before = positionOf(editor, 'title') - 1
  editor.view.dispatch(editor.state.tr.setNodeMarkup(before, undefined, { level: 2 }))
  const changed = 'top\n\n### title\n\nend'
  replaceChangedRichMarkdown(editor, changed)
  editor.commands.undo()
  expect(editor.getMarkdown()).toBe(changed)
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

it('keeps a requested replacement apart from what was typed just before and after it', () => {
  const editor = openNote('saved')
  editor.view.dispatch(editor.state.tr.insertText(' draft', positionOf(editor, 'saved') + 5))
  replaceChangedRichMarkdown(editor, 'saved', { asUndoStep: true })
  editor.view.dispatch(editor.state.tr.insertText(' next', positionOf(editor, 'saved') + 5))

  editor.commands.undo()
  expect(editor.getMarkdown()).toBe('saved')
  editor.commands.undo()
  expect(editor.getMarkdown()).toBe('saved draft')
  editor.destroy()
})
