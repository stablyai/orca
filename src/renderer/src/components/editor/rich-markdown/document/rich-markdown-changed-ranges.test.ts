// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { replaceChangedRichMarkdown } from './rich-markdown-changed-ranges'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'

it('undoes what was typed here, and nothing else, after the file changed around it', () => {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: '# Plan\n\n- [ ] one\n- [ ] two\n- [ ] three\n\n## end',
    contentType: 'markdown'
  })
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
