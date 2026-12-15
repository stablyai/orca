import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { claudeMessageWithoutSyntheticText } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'
import { isClaudeToolUseContent } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isBotProseBlock } from '../../../../shared/bot-quiet-result'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionReplyBoundaryBody } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ClaudeRowStamp } from '../../subagents/claude-provisional-row-corrections'
import type { ClaudeJournalTranslator } from './claude-journal-translator-contract'

export { claudeMessageWithoutSyntheticText }

export function withClaudeConversationContent(
  handle: ClaudeJournalTranslator['handle']
): ClaudeJournalTranslator['handle'] {
  return (event) => {
    if (event.type === 'message') {
      const message = claudeMessageWithoutSyntheticText(event.message)
      if (!message) {
        return
      }
      event = { ...event, message }
    }
    handle(event)
  }
}

function originKind(frame: Record<string, unknown>): string | null {
  const kind = asRecord(frame.origin)?.kind
  if (typeof kind === 'string' && kind) {
    return kind
  }
  const source = frame.turnOrigin
  return typeof source === 'string' && source ? (source === 'sdk' ? 'human' : source) : null
}

export function isClaudeNonHumanProviderOrigin(frame: Record<string, unknown>): boolean {
  const origin = originKind(frame)
  return origin !== null && origin !== 'human'
}

export function classifyClaudeUserFrame(
  frame: Record<string, unknown>,
  { matchesOrcaSend = false } = {}
) {
  if (frame.type === 'user') {
    if (matchesOrcaSend) {
      return 'human'
    }
    if (frame.isCompactSummary === true) {
      return 'injected'
    }
    const origin = originKind(frame)
    if (origin === 'human') {
      return 'human'
    }
    if (origin) {
      return frame.isSidechain === true || typeof frame.parent_tool_use_id === 'string'
        ? 'injected'
        : 'provider-delivery'
    }
    if (frame.isMeta === true || frame.isSynthetic === true) {
      return 'injected'
    }
  }
  return 'legacy-unattributed'
}

export function isClaudeInjectedUserMessage(frame: Record<string, unknown>): boolean {
  const kind = classifyClaudeUserFrame(frame)
  return kind === 'injected' || kind === 'provider-delivery'
}

export function isClaudeProviderDeliveryTurnStart(
  frame: Record<string, unknown>,
  options?: { matchesOrcaSend?: boolean }
): boolean {
  return classifyClaudeUserFrame(frame, options) === 'provider-delivery'
}

export function observeClaudeStreamTool(
  ctx: { turn: { clearRootWordsReply: () => void }; streamedText: { flush: () => void } },
  frame: Record<string, unknown>
): void {
  if (frame.type !== 'stream_event' || typeof frame.parent_tool_use_id === 'string') {
    return
  }
  const event = asRecord(frame.event)
  if (event?.type === 'content_block_start' && isClaudeToolUseContent(event.content_block)) {
    // A delayed checkpoint for pre-tool narration must not re-arm the reply.
    ctx.streamedText.flush()
    ctx.turn.clearRootWordsReply()
  }
}

export function noteClaudeRootWordsReply(
  turn: { noteRootWordsReply: (key: string, hasWords: boolean) => void },
  identity: AgentJournalItemIdentity,
  body: AgentJournalMessageItem
): void {
  if (body.role === 'assistant') {
    turn.noteRootWordsReply(agentJournalItemKey(identity), body.blocks.some(isBotProseBlock))
  }
}

/** Lift idle reopen suppression or mark an in-turn reply boundary on standalone root provider deliveries. */
export function journalClaudeProviderDelivery(
  ctx: {
    sink: StructuredAgentSessionEventSink
    turn: {
      readonly isOpen: boolean
      allowReopen: () => void
      consumeUnboundedWordsReply: () => boolean
    }
  },
  envelope: { role: 'assistant' | 'user'; parentToolUseId: string | null },
  frame: Record<string, unknown>,
  identity: AgentJournalItemIdentity,
  stamp: ClaudeRowStamp
): boolean {
  if (
    envelope.role !== 'user' ||
    envelope.parentToolUseId !== null ||
    !isClaudeProviderDeliveryTurnStart(frame)
  ) {
    return false
  }
  if (!ctx.turn.isOpen) {
    ctx.turn.allowReopen()
    return false
  }
  if (!ctx.turn.consumeUnboundedWordsReply()) {
    return false
  }
  const body: AgentJournalItemBody = { kind: 'status', ...agentSessionReplyBoundaryBody() }
  ctx.sink.appendItem(identity, body, { ...stamp(identity, body), lifecycle: true })
  return true
}
