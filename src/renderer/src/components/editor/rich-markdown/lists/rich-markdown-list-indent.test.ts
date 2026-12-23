// @vitest-environment happy-dom
import { Editor } from '@tiptap/react'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import {
  indentRichMarkdownListItem,
  outdentRichMarkdownListItem
} from './rich-markdown-list-indent'

it('nests a restarted section with its children and preserves unselected numbering', () => {
  const editor = new Editor({
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content: `<ol start="3"><li>Plan<ol><li>Prepare</li></ol></li></ol>
      <ol start="7"><li>Updates<ol><li>Notify</li></ol></li><li>Review</li></ol>`
  })
  try {
    const firstList = editor.state.doc.firstChild!
    editor.commands.setTextSelection(firstList.nodeSize + 3)
    expect(indentRichMarkdownListItem(editor)).toBe(true)
    expect(editor.getMarkdown().trimEnd()).toBe(
      '3. Plan\n   1. Prepare\n   2. Updates\n      1. Notify\n\n8. Review'
    )
    expect(editor.state.selection.$from.parent.textContent).toBe('Updates')
    expect(outdentRichMarkdownListItem(editor)).toBe(true)
    expect(editor.getMarkdown().trimEnd()).toBe(
      '3. Plan\n   1. Prepare\n4. Updates\n   1. Notify\n\n8. Review'
    )
  } finally {
    editor.destroy()
  }
})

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
  } finally {
    editor.destroy()
  }
})
