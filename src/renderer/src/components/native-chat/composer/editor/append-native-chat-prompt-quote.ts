import { closeHistory } from '@tiptap/pm/history'
import { Fragment, Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'
import { focusMountedNativeChatEditor } from './native-chat-mounted-editor-view'
import { promptText, promptTextOffset, promptTextPosition } from './native-chat-prompt-document'
import { QUOTE_NODE } from './native-chat-prompt-document-text'

export function appendPromptQuote(editor: Editor, token: string): void {
  const { doc, schema, tr } = editor.state
  const kept = promptText(doc).trimEnd()
  const paragraph = schema.nodes.paragraph
  const quote = paragraph.create(null, schema.nodes[QUOTE_NODE].create({ token }))
  const blocks = [quote, paragraph.create(), paragraph.create()]

  if (kept) {
    const from = promptTextPosition(doc, kept.length)
    const suffix = kept.slice(promptTextOffset(doc, from))
    const content = Fragment.fromArray([
      paragraph.create(null, suffix ? schema.text(suffix) : null),
      paragraph.create(),
      ...blocks
    ])
    tr.replaceRange(from, doc.content.size - 1, new Slice(content, 1, 1))
  } else {
    tr.replaceWith(0, doc.content.size, blocks)
  }

  editor.view.dispatch(closeHistory(tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView()))
  editor.view.dispatch(closeHistory(editor.state.tr))
  focusMountedNativeChatEditor(editor)
}
