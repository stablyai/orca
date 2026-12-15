import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { claudeMessageWithoutSyntheticText } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'
import { isClaudeToolUseContent } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isKnownHarnessDeliveryTurnText } from '../../../../shared/agent-session/journal/harness-injected-user-turns'
import { agentSessionReplyBoundaryBody } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ClaudeRowStamp } from '../../subagents/claude-provisional-row-corrections'
import type { ClaudeJournalTranslator } from './claude-journal-translator-contract'

export { claudeMessageWithoutSyntheticText }

const CLAUDE_USER_FRAME_HEAD_LIMIT = 320

function claudeUserFrameText(frame: Record<string, unknown>): string {
  const content = asRecord(frame.message)?.content
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return ''
  }
  let text = ''
  for (const part of content) {
    const block = asRecord(part)
    if (block?.type !== 'text' || typeof block.text !== 'string') {
      continue
    }
    text += block.text.slice(0, CLAUDE_USER_FRAME_HEAD_LIMIT - text.length)
    if (text.length >= CLAUDE_USER_FRAME_HEAD_LIMIT) {
      break
    }
  }
  return text
}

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

export function isClaudeInjectedUserMessage(frame: Record<string, unknown>): boolean {
  return (
    frame.type === 'user' &&
    (frame.isMeta === true ||
      frame.isSynthetic === true ||
      frame.isCompactSummary === true ||
      asRecord(frame.origin)?.kind === 'task-notification')
  )
}

/** A delivered provider turn (task notification, cross-session, teammate, agent, or channel): Claude resuming on its own. */
export function isClaudeProviderDeliveryTurnStart(frame: Record<string, unknown>): boolean {
  const originKind = asRecord(frame.origin)?.kind
  return (
    frame.type === 'user' &&
    originKind !== 'human' &&
    frame.isMeta !== true &&
    frame.isSynthetic !== true &&
    frame.isCompactSummary !== true &&
    (originKind === 'task-notification' ||
      isKnownHarnessDeliveryTurnText(claudeUserFrameText(frame)))
  )
}

export function observeClaudeStreamWords(
  turn: { noteRootWordsReply: () => void; clearRootWordsReply: () => void },
  frame: Record<string, unknown>,
  delta: { parentToolUseId: string | null } | null
): void {
  if (delta) {
    if (delta.parentToolUseId === null) {
      turn.noteRootWordsReply()
    }
    return
  }
  if (
    frame.type === 'stream_event' &&
    !(typeof frame.parent_tool_use_id === 'string' && frame.parent_tool_use_id.length > 0)
  ) {
    const event = asRecord(frame.event)
    if (event?.type === 'content_block_start' && isClaudeToolUseContent(event.content_block)) {
      turn.clearRootWordsReply()
    }
  }
}

export function noteClaudeRootWordsReply(
  turn: { noteRootWordsReply: () => void },
  messageBody: AgentJournalMessageItem | null,
  toolUseCount: number
): void {
  if (
    messageBody?.role === 'assistant' &&
    toolUseCount === 0 &&
    messageBody.blocks.some((block) => block.type === 'text' && /\S/.test(block.text))
  ) {
    turn.noteRootWordsReply()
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
