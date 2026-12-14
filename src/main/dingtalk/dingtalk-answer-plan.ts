// How an answer is split for DingTalk: the AI card's final content, then Markdown messages.
import {
  normalizeForCard,
  parseDingTalkConversationExternalId,
  splitDingTalkMarkdown
} from './dingtalk-message-text'
import type { DingTalkTarget } from './dingtalk-rest-client'
import { DINGTALK_CARD_CONTENT_LIMIT } from './dingtalk-status-cards'

export const MESSAGE_CHUNK_LIMIT = 3_500
export const MAX_MESSAGES = 8

export function outboxTarget(externalId: string, clientId: string): DingTalkTarget | null {
  const parsed = parseDingTalkConversationExternalId(externalId)
  if (!parsed || parsed.clientId !== clientId) {
    return null
  }
  return parsed.kind === 'dm'
    ? { kind: 'dm', staffId: parsed.staffId }
    : { kind: 'group', openConversationId: parsed.openConversationId }
}

/** The answer as ordered parts: the card's final content first when a card is live, then messages. */
export function planDingTalkAnswer(markdown: string, hasCard: boolean): string[] {
  if (hasCard) {
    const card = normalizeForCard(markdown)
    if (card.length <= DINGTALK_CARD_CONTENT_LIMIT) {
      return [card]
    }
  }
  const chunks = splitDingTalkMarkdown(markdown, MESSAGE_CHUNK_LIMIT)
  const capped =
    chunks.length > MAX_MESSAGES
      ? [
          ...chunks.slice(0, MAX_MESSAGES - 1),
          `${chunks[MAX_MESSAGES - 1]}\n\n…Open Orca for the full reply.`
        ]
      : chunks
  return hasCard
    ? [normalizeForCard(`${capped[0]}\n\n(continued below)`), ...capped.slice(1)]
    : capped
}
