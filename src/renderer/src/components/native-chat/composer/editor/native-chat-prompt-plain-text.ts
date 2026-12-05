import type { Editor } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
import { toLfPastedText } from '@/lib/clipboard/clipboard-line-endings'
import type { NativeChatComposerInput } from './native-chat-composer-input'

export function nativeChatPromptPlainTextActions(
  editor: Editor
): Required<Pick<NativeChatComposerInput, 'hasStructuredContent' | 'replacePlainText'>> {
  return {
    hasStructuredContent: () => {
      let hasStructuredContent = false
      editor.state.doc.descendants((node) => {
        if (!node.isText && node.type.name !== 'paragraph' && node.type.name !== 'hardBreak') {
          hasStructuredContent = true
        }
        return !hasStructuredContent
      })
      return hasStructuredContent
    },
    replacePlainText: (text) => {
      const { schema, state, view } = editor
      const paragraphs = toLfPastedText(text)
        .split('\n')
        .map((line) => schema.nodes.paragraph.create(null, line ? schema.text(line) : null))
      const transaction = closeHistory(state.tr).replaceWith(0, state.doc.content.size, paragraphs)
      view.dispatch(transaction.setSelection(TextSelection.atEnd(transaction.doc)))
    }
  }
}
