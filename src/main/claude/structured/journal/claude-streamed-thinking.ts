import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  endedJournalReasoning,
  journalReasoningBody
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-reasoning-row'
import type { AgentSessionDeltaCoalescerDeps } from '../../../native-chat/agent-session-wire/publication/subscribers/agent-session-delta-coalescer'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { createClaudeStreamedBlockRegistry } from './claude-streamed-block-identity'
import { claudeNarrationBlock, isClaudeNarration } from '../../transcripts/claude-narration'
import {
  createClaudeStreamedTextCheckpoints,
  type ClaudeStreamedBlockEnd
} from './claude-streamed-text-checkpoints'
import {
  claudeRecord,
  claudeText,
  claudeThinkingIdentity,
  type ClaudeMessageEnvelope
} from './claude-structured-item-translation'
import type { ClaudeSubagentLinkageSource } from '../../subagents/claude-subagent-linkage'

function streamScope(frame: Record<string, unknown>): string | null {
  const event = claudeRecord(frame.event)
  const sessionId = claudeText(frame.session_id)
  if (frame.type !== 'stream_event' || event?.type !== 'message_start' || !sessionId) {
    return null
  }
  return `${sessionId}/${claudeText(frame.parent_tool_use_id) ?? ''}`
}

export type ClaudeStreamedThinking = ReturnType<typeof createClaudeStreamedThinking>

type ClaudeThinkingFinal = {
  identity: AgentJournalItemIdentity
  body: AgentJournalMessageItem
  startedAt?: number
}

/** Keep thinking deltas and their final frame on one row until finalization or turn end. */
export function createClaudeStreamedThinking(deps: {
  sink: StructuredAgentSessionEventSink
  producer: ClaudeSubagentLinkageSource
  turnScope: () => AgentJournalTurnScope
  coalesceMs?: number
  schedule?: AgentSessionDeltaCoalescerDeps['schedule']
}) {
  const blocks = createClaudeStreamedBlockRegistry('thinking')
  const open = new Map<string, { scope: string; startedAt: number }>()
  const checkpoints = createClaudeStreamedTextCheckpoints({
    ...(deps.coalesceMs === undefined ? {} : { coalesceMs: deps.coalesceMs }),
    ...(deps.schedule ? { schedule: deps.schedule } : {}),
    producer: deps.producer,
    sink: deps.sink,
    liveBody: (text) => journalReasoningBody(text, { state: 'running' }),
    persist: (identity, text, options, ended, onCommitted) => {
      const body = journalReasoningBody(
        text,
        ended ? endedJournalReasoning(ended.completedAt) : { state: 'running' }
      )
      if (body) {
        const startedAt = open.get(agentJournalItemKey(identity))?.startedAt
        deps.sink.appendItem(
          identity,
          body,
          {
            ...options,
            turnScope: deps.turnScope(),
            // Preserve block start time despite delayed text or writes.
            ...(startedAt === undefined ? {} : { observedAt: startedAt }),
            // Preserve terminal writes under pressure so reasoning cannot remain open.
            ...(ended ? { lifecycle: true } : {})
          },
          onCommitted
        )
        deps.sink.publish()
      }
    }
  })
  const finish = (ended: ClaudeStreamedBlockEnd, scope?: string): void => {
    checkpoints.finish(
      ended,
      scope === undefined ? undefined : (key) => open.get(key)?.scope === scope
    )
    for (const [key, block] of open) {
      if (scope === undefined || block.scope === scope) {
        open.delete(key)
      }
    }
  }

  return {
    observe: (frame: Record<string, unknown>, observedAt: number): boolean => {
      // A new message abandons unfinished blocks in the same stream.
      const restarted = streamScope(frame)
      if (restarted !== null) {
        finish({ completedAt: observedAt }, restarted)
      }
      if (blocks.placeAt(frame)) {
        return true
      }
      const delta = blocks.observe(frame, observedAt)
      if (!delta) {
        return false
      }
      const identity = delta.identity
      if (identity.provider === 'claude') {
        open.set(agentJournalItemKey(identity), {
          scope: `${identity.sessionId}/${delta.parentToolUseId ?? ''}`,
          startedAt: delta.startedAt
        })
      }
      checkpoints.append(identity, delta.text, delta.parentToolUseId)
      return true
    },
    /** Close the streamed row if present; only streaming gives us an observed end time. */
    finalize: (
      envelope: ClaudeMessageEnvelope,
      observedAt: number,
      /** A relay continuation's final: with no streamed block, its block stop places it. */
      continued = false
    ): ClaudeThinkingFinal[] => {
      const thinking = envelope.content
        .map(claudeRecord)
        .filter((part) => part?.type === 'thinking')
      return thinking.flatMap((part, index) => {
        const streamed = blocks.reconcile(envelope)
        const identity =
          streamed?.identity ??
          claudeThinkingIdentity(
            envelope.sessionId,
            index === 0 ? envelope.uuid : `${envelope.uuid}:${index}`
          )
        const key = agentJournalItemKey(identity)
        const retired = streamed?.retired ? agentJournalItemKey(streamed.retired) : key
        // A textless final frame still closes its streamed row.
        const text = claudeText(part?.thinking) ?? checkpoints.latest(retired) ?? ''
        for (const each of new Set([key, retired])) {
          checkpoints.forget(each)
          open.delete(each)
        }
        if (streamed?.retired) {
          deps.sink.appendTombstone(streamed.retired, { lifecycle: true })
        }
        const body: AgentJournalMessageItem | null =
          text.trim() && isClaudeNarration(part)
            ? { kind: 'message', role: 'assistant', blocks: [claudeNarrationBlock(text)] }
            : journalReasoningBody(text, endedJournalReasoning(streamed ? observedAt : undefined))
        const { messageId } = envelope
        if (body && !streamed && continued && thinking.length === 1 && messageId) {
          blocks.holdUnplaced({ ...envelope, messageId }, (row) => {
            deps.sink.appendItem(row, body, { turnScope: deps.turnScope(), lifecycle: true })
            deps.sink.appendTombstone(identity, { lifecycle: true })
          })
        }
        return body
          ? [{ identity, body, ...(streamed ? { startedAt: streamed.startedAt } : {}) }]
          : []
      })
    },
    /** End root reasoning only; a subagent's streams continue. */
    finishRoot: (sessionId: string, completedAt: number): void => {
      finish({ completedAt }, `${sessionId}/`)
      blocks.clearScope(sessionId, null)
    },
    finishOpen: (completedAt: number): void => {
      finish({ completedAt })
      blocks.clear()
    },
    flush: checkpoints.flush,
    reattribute: checkpoints.reattribute,
    dispose: (): void => {
      blocks.clear()
      open.clear()
      checkpoints.dispose()
    },
    get pending() {
      return checkpoints.pending
    },
    get unsaved() {
      return checkpoints.unsaved
    }
  }
}
