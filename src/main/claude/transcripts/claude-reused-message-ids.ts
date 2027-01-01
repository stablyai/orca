import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  claudeMessageBody,
  claudeMessageIdentity,
  claudeRecord,
  claudeText,
  claudeThinkingIdentity,
  claudeThinkingText,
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

/** The identities an imported reply goes by, the one it is saved under first. */
export function claudeReplyIdentities(input: {
  envelope: ClaudeMessageEnvelope
  row: Record<string, unknown>
  peek: (key: string) => AgentJournalRenderItem | null
  reusedIds: ClaudeReusedMessageIds
  /** The import added this turn's prompt, so the chat holds no part of its replies. */
  promptAdded: boolean
}): AgentJournalItemIdentity[] {
  const { envelope, promptAdded } = input
  const { source, frame } = claudeTranscriptAssistantIdentities(envelope, input.row)
  // A saved frame row is this reply's alone; its id's source block can be another reply's.
  if (!source || input.peek(agentJournalItemKey(frame))) {
    return [frame]
  }
  const block = input.peek(agentJournalItemKey(source))
  const reused = envelope.messageId !== null && input.reusedIds.has(envelope.messageId)
  const named = block
    ? !(reused && promptAdded) && isSavedClaudeReply(block.body, envelope, reused || promptAdded)
    : !reused
  return named ? [source, frame] : [frame]
}

/** Whether a reply saved under a source block can be this row: its whole text or, unless
 *  `wholeOnly`, the part streamed before a cut. */
export function isSavedClaudeReply(
  saved: AgentJournalItemBody,
  envelope: ClaudeMessageEnvelope,
  wholeOnly = false
): boolean {
  if (saved.kind !== 'message') {
    return !wholeOnly
  }
  const thinking = claudeThinkingText(envelope)
  const text = blockText(claudeMessageBody(envelope)?.blocks ?? [])
  const savedText = blockText(saved.blocks)
  const rowText = (saved.role === 'reasoning' ? (thinking ?? '') : text).trim()
  if (wholeOnly) {
    return rowText === savedText
  }
  // A row without text, such as redacted thinking, writes nothing over the saved one.
  return rowText.startsWith(savedText) || (!thinking && !text)
}

const blockText = (blocks: AgentJournalMessageItem['blocks']): string =>
  blocks
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
    .trim()
