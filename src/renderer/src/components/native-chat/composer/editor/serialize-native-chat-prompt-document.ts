import type { JSONContent } from '@tiptap/react'
import { QUOTE_NODE, SIDE_CHAT_NODE } from './native-chat-prompt-document-text'

export function serializePromptQuote(token: string): JSONContent {
  return { type: 'text', text: token, attrs: { [QUOTE_NODE]: true } }
}

/** Older builds can read these pills as text without knowing their node types. */
export function serializePromptDocument(node: JSONContent): JSONContent {
  if (!node.content) {
    return node
  }
  const content: JSONContent[] = []
  for (const child of node.content) {
    const next =
      child.type === SIDE_CHAT_NODE
        ? { type: 'text', text: String(child.attrs?.token ?? '') }
        : child.type === QUOTE_NODE
          ? serializePromptQuote(String(child.attrs?.token ?? ''))
          : serializePromptDocument(child)
    const previous = content.at(-1)
    if (
      next.type === 'text' &&
      previous?.type === 'text' &&
      !next.marks &&
      !previous.marks &&
      !next.attrs &&
      !previous.attrs
    ) {
      content[content.length - 1] = {
        ...previous,
        text: `${previous.text ?? ''}${next.text ?? ''}`
      }
    } else {
      content.push(next)
    }
  }
  return { ...node, content }
}
