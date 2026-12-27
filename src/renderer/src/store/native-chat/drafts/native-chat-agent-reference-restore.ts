import type { JSONContent } from '@tiptap/react'
import {
  framedAgentLabel,
  wholeMentionIndex,
  type SentAgentMention
} from '#shared/orchestration/mailbox/orchestration-agent-reference'
import { promptLeafString } from './native-chat-prompt-document-text'

/** A sent body as a draft again: each mention's `@label` is its chip, so sending writes its note anew. */
export function restoreNativeChatAgentReferences(
  body: JSONContent,
  mentions: readonly SentAgentMention[],
  hostKey: string
): { text: string; document: JSONContent } {
  // Longest first: a label that starts a longer label does not take its place.
  const chips = mentions
    .map(({ label, kind, address, session }) => ({
      token: `@${framedAgentLabel(label)}`,
      node: {
        type: 'nativeChatAgentReference',
        attrs: {
          label,
          address,
          hostKey,
          kind: kind ?? '',
          session: session ?? '',
          agentType: ''
        }
      }
    }))
    .sort((a, b) => b.token.length - a.token.length)
  const split = (text: string): JSONContent[] => {
    const next = chips
      .map(({ token, node }) => ({ token, node, at: wholeMentionIndex(text, token) }))
      .filter(({ at }) => at !== -1)
      .sort((a, b) => a.at - b.at)[0]
    if (!next) {
      return text ? [{ type: 'text', text }] : []
    }
    const { token, node, at } = next
    return [
      ...(at > 0 ? [{ type: 'text', text: text.slice(0, at) }] : []),
      node,
      ...split(text.slice(at + token.length))
    ]
  }
  const content = (body.content ?? []).map((block) => ({
    ...block,
    content: block.content?.flatMap((node) =>
      node.type === 'text' ? split(node.text ?? '') : [node]
    )
  }))
  const text = content
    .map((block) =>
      (block.content ?? [])
        .map((node) => promptLeafString(node.type, node.attrs, node.text))
        .join('')
    )
    .join('\n')
  return { text, document: { ...body, content } }
}
