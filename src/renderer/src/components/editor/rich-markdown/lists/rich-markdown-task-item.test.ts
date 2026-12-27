// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function createEditor(content: string): Editor {
  return new Editor({
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content,
    contentType: 'markdown'
  })
}

function type(editor: Editor, text: string): void {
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

it('makes a task of the bullet a checkbox is typed in, keeping its children and neighbors', () => {
  const editor = createEditor('- Plan\n- Ship\n  - Tag\n-')
  try {
    editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize - 3)
    type(editor, '[ ] Announce')
    editor.commands.setTextSelection(11)
    type(editor, '[x] ')
    expect(editor.getMarkdown().trimEnd()).toBe('- Plan\n\n- [x] Ship\n  - Tag\n- [ ] Announce')
    editor.commands.undoInputRule()
    expect(editor.getMarkdown().trimEnd()).toBe('- Plan\n- \\[x\\] Ship\n  - Tag\n\n- [ ] Announce')
  } finally {
    editor.destroy()
  }
})

it('makes a task of a bullet nested under one that starts with a heading, keeping the heading', () => {
  const editor = createEditor('- # Release\n  - Tag')
  try {
    editor.commands.setTextSelection(editor.state.doc.content.size - 'Tag'.length - 5)
    type(editor, '[ ] ')
    expect(editor.getMarkdown().trimEnd()).toBe('- \n  # Release\n  - [ ] Tag')
  } finally {
    editor.destroy()
  }
})

it('keeps a real task below a bullet with a bare checkbox', () => {
  const editor = createEditor('- [ ]\n- [x] Later')
  try {
    const { doc } = editor.state
    expect(doc.children.map(({ type }) => type.name)).toEqual(['bulletList', 'taskList'])
    expect(doc.child(1).child(0).attrs.checked).toBe(true)
  } finally {
    editor.destroy()
  }
})
