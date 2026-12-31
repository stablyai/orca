import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import {
  claudeMessageIdentity,
  claudeRecord,
  claudeText,
  claudeThinkingIdentity,
  type ClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeSourceBlockId } from '../structured/journal/claude-streamed-block-identity'

export type ClaudeReusedMessageIds = { has: (messageId: string) => boolean }

/**
 * Marks each message id the rows show on more than one message. The Messages API issues an id
 * once, but some gateways answer every message with the same one, and a source block keyed by it
 * would name every reply at once. One block index under an id twice proves it.
 */
export function createClaudeReusedMessageIdObserver() {
  const reused = new Set<string>()
  const blocks = new Set<string>()
  return {
    has: (messageId: string): boolean => reused.has(messageId),
    observe: (row: Record<string, unknown>): void => {
      const id = row.type === 'assistant' ? claudeText(claudeRecord(row.message)?.id) : null
      const index = row.apiBlockIndex
      if (!id || typeof index !== 'number') {
        return
      }
      const block = claudeSourceBlockId(id, index)
      if (blocks.has(block)) {
        reused.add(id)
      } else {
        blocks.add(block)
      }
    }
  }
}

/** The saved rows an assistant transcript row can be: its source block, preferred, and its own
 *  frame. A reused id names no source block, as the live stream names none. */
export function claudeTranscriptAssistantIdentities(
  envelope: ClaudeMessageEnvelope,
  row: Record<string, unknown>,
  reusedIds?: ClaudeReusedMessageIds
): { source: AgentJournalItemIdentity | null; frame: AgentJournalItemIdentity } {
  const source =
    envelope.messageId &&
    !reusedIds?.has(envelope.messageId) &&
    typeof row.apiBlockIndex === 'number'
      ? {
          provider: 'claude' as const,
          sessionId: envelope.sessionId,
          uuid: claudeSourceBlockId(envelope.messageId, row.apiBlockIndex)
        }
      : null
  const frame = envelope.content.some((part) => claudeRecord(part)?.type === 'thinking')
    ? claudeThinkingIdentity(envelope.sessionId, envelope.uuid)
    : claudeMessageIdentity(envelope)
  return { source, frame }
}
