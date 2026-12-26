import {
  endedRunningAgentJournalToolCall,
  type AgentJournalRunningCallEnd
} from '../../../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  endedJournalReasoning,
  withJournalReasoningLifecycle,
  type JournalReasoningLifecycle
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-reasoning-row'
import type { CodexStructuredItemStreams } from './codex-structured-item-stream-contracts'
import {
  codexJournalItem,
  codexStreamingJournalItem,
  type CodexJournalItem
} from './codex-structured-item-translation'
import type { CodexActiveJournalItem } from '../journal/codex-structured-journal-contracts'

/** Prefer streamed text so unfinished rows retain partial output. */
function codexActiveItemBody(
  active: CodexActiveJournalItem,
  streams: Pick<CodexStructuredItemStreams, 'snapshot' | 'heldOutput'>
): AgentJournalItemBody | null {
  const streamed = streams.snapshot(active.threadId, active.item.id)
  const { body } = streamed
    ? codexStreamingJournalItem(active.item, streamed.text)
    : codexJournalItem(active.item, active.helperName)
  const held = streams.heldOutput(active.threadId, active.item.id)
  return held && body?.kind === 'tool-call' ? { ...body, output: held } : body
}

/** An empty reasoning or reply completion still closes the row built from streamed text. */
export function codexCompletedItem(
  completed: CodexJournalItem,
  active: CodexActiveJournalItem | undefined,
  streams: Pick<CodexStructuredItemStreams, 'snapshot' | 'heldOutput'>
): CodexJournalItem {
  if (completed.body || !active) {
    return completed
  }
  const streamedReply =
    active.item.type === 'agentMessage' &&
    streams.snapshot(active.threadId, active.item.id)?.text.trim()
  if (active.item.type !== 'reasoning' && !streamedReply) {
    return completed
  }
  return { body: codexActiveItemBody(active, streams), handled: true }
}

export function withCodexItemLifecycle(
  item: CodexJournalItem,
  state: JournalReasoningLifecycle,
  /** When the agent was seen to finish the item; absent while it runs and for history. */
  endedAt?: number
): CodexJournalItem {
  if (endedAt !== undefined && item.body?.kind === 'message' && item.body.role === 'assistant') {
    return { ...item, body: { ...item.body, ...endedJournalReasoning(endedAt) } }
  }
  return item.body ? { ...item, body: withJournalReasoningLifecycle(item.body, state) } : item
}

export function interruptedCodexItemBody(
  active: CodexActiveJournalItem,
  streams: Pick<CodexStructuredItemStreams, 'snapshot' | 'heldOutput'>,
  end: { at?: number; call?: AgentJournalRunningCallEnd } = {}
): AgentJournalItemBody | null {
  // Codex never completes an image generation the turn abandoned, so its started status is stale.
  const body = codexActiveItemBody(
    active.item.type === 'imageGeneration'
      ? { ...active, item: { ...active.item, status: 'interrupted' } }
      : active,
    streams
  )
  if (!body) {
    return null
  }
  if (body.kind === 'tool-call') {
    return end.call
      ? endedRunningAgentJournalToolCall(body, end.call)
      : { ...body, state: 'failed' }
  }
  if (body.kind === 'message') {
    return withJournalReasoningLifecycle(body, endedJournalReasoning(end.at))
  }
  if (body.kind === 'diff') {
    return { kind: 'status', text: 'File changes were interrupted before completion.' }
  }
  return body
}
