// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

it('makes a task of the bullet a checkbox is typed in, keeping its children and neighbors', () => {
  const editor = new Editor({
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: '<ul><li>Plan</li><li>Ship<ul><li>Tag</li></ul></li><li></li></ul>'
  })
  const type = (text: string): void => {
    for (const char of text) {
      const { from, to } = editor.state.selection
      const insert = () => editor.state.tr.insertText(char, from, to)
      const handled = editor.view.someProp('handleTextInput', (handle) =>
        handle(editor.view, from, to, char, insert)
      )
      if (!handled) {
        editor.view.dispatch(insert())
      }
    }
  }
  try {
    editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize - 3)
    type('[ ] Announce')
    editor.commands.setTextSelection(11)
    type('[x] ')
    expect(editor.getMarkdown().trimEnd()).toBe('- Plan\n\n- [x] Ship\n  - Tag\n- [ ] Announce')
    editor.commands.undoInputRule()
    expect(editor.getMarkdown().trimEnd()).toBe(
      '- Plan\n- \\[x\\] Ship\n  - Tag\n\n- [ ] Announce'
    )
  } finally {
    editor.destroy()
  }
})
