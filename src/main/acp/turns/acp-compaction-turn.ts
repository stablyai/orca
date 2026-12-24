// Consume /compact output; select its one result: an ordinary provider failure or the command's own row.

import { agentSessionCompactCommandText } from '../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import type {
  AgentSessionContextUsage,
  AgentSessionContextUsed
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { providerDiagnostic } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import {
  AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION,
  agentSessionCompactionRow
} from '../../../shared/agent-session/conversation-context/agent-session-compaction'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { structuredCompactionOutcome } from '../../native-chat/agent-session-wire/operations/structured-conversation-command-outcome'
import type { AcpDialect, AcpDialectNotification, AcpTurnEnding } from '../acp-dialects/acp-dialect'
import {
  acpProviderFailed,
  acpStopReasonFailed,
  mergeAcpTurnFailureEvidence,
  type AcpTurnFailureEvidence,
  type AcpTurnFailureReport
} from './acp-turn-failure-evidence'
import type { AcpTurnFailures } from '../timeline/acp-turn-failures'
import { AcpAgentError } from '../transport/acp-errors'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { acpUsedEstimate } from '../timeline/acp-context-usage'
import type { ContentBlock, SessionUpdate } from '../generated/acp-protocol.generated'

export function acpCompactPrompt(instructions?: string, command?: string): ContentBlock[] {
  return [{ type: 'text', text: agentSessionCompactCommandText(instructions, command) }]
}

export type AcpCompaction = {
  reply: string
  failure?: AcpTurnFailureEvidence
  startedId?: string
  completedId?: string
  cancelledIds?: Set<string>
  statusOnly429?: true
  onRejection?: AcpTurnFailureEvidence
  // null means the notice preceded the first completion.
  completionAtNotice?: string | null
  messageOrder?: Map<string, number>
  completedThrough?: number
  noticeOrder?: number
  /** The agent restated context usage during the compaction. */
  usageReported?: true
}

export type AcpCompactionFrame = {
  failureDetail?: string
  failure?: AcpTurnFailureReport
  end?: Omit<AcpTurnEnding, 'at' | 'notSignedIn'>
  usage?: AgentSessionContextUsage
}

/** Older OMP sends the 429 status on the RPC and the provider's words in a reply. */
export function isAcpStatusOnly429(error: Error): boolean {
  return (
    error instanceof AcpAgentError &&
    error.message.endsWith('Provider request failed') &&
    isRecord(error.data) &&
    error.data.httpStatus === 429
  )
}

/** A late chunk can continue its original reply, but cannot quote a newer diagnostic. */
export function consumeEarlierCompactionChunk(
  compaction: AcpCompaction,
  update: SessionUpdate | undefined,
  mapped: Extract<AcpDialectNotification, { disposition: 'map' }> | undefined,
  dialect: AcpDialect
): boolean {
  if (
    update?.sessionUpdate !== 'agent_message_chunk' &&
    update?.sessionUpdate !== 'agent_thought_chunk'
  ) {
    return false
  }
  if (update.sessionUpdate === 'agent_message_chunk' && dialect.providerRetry?.(update)) {
    return true
  }
  if (!mapped?.provisionalFailure && (mapped?.failure || mapped?.failureDetail)) {
    return false
  }
  const id = update.messageId
  const messages = (compaction.messageOrder ??= new Map())
  const order = id ? (messages.get(id) ?? messages.size) : messages.size
  if (id && order === messages.size) {
    messages.set(id, order)
  }
  if (order < (compaction.completedThrough ?? 0)) {
    return true
  }
  if (order < (compaction.noticeOrder ?? 0)) {
    return mapped?.provisionalFailure || readAcpCompactionUpdate(compaction, update, dialect)
  }
  if (mapped?.provisionalFailure) {
    compaction.noticeOrder = order
  }
  return false
}

/** The status-only 429 path sees the same later reports, in the same order. */
function recordCompactionFailure(compaction: AcpCompaction, report: AcpTurnFailureReport): void {
  if (compaction.onRejection && !compaction.statusOnly429) {
    compaction.onRejection = mergeAcpTurnFailureEvidence(compaction.onRejection, report)
  }
  compaction.failure = mergeAcpTurnFailureEvidence(compaction.failure, report)
}

/** A later start can prove the first completion belonged to a different command. */
export function prependAcpCompactionFailure(
  compaction: AcpCompaction,
  first?: AcpTurnFailureReport | AcpTurnFailureEvidence
): void {
  if (!first) {
    return
  }
  const later = compaction.failure
  const earlier = 'text' in first ? first : mergeAcpTurnFailureEvidence(undefined, first)
  compaction.failure = later
    ? mergeAcpTurnFailureEvidence(earlier, {
        ...later,
        stopReason: later.usageLimited ? 'rate_limit' : 'error',
        failureDetail: later.text,
        failureFrame: later.frame
      })
    : earlier
}

/** Returns true when the update belongs to the compaction. */
export function readAcpCompactionUpdate(
  compaction: AcpCompaction,
  update: SessionUpdate,
  dialect: Pick<AcpDialect, 'compactionUpdate'>
): boolean {
  const report =
    update.sessionUpdate === 'compaction_update' ? update : dialect.compactionUpdate?.(update)
  if (report) {
    if (report.status === 'in_progress') {
      compaction.startedId = report.compactionId
    }
    // A completion can be the first report. Later patches cannot settle a different command.
    const activeId = compaction.startedId ?? compaction.completedId
    if (
      report.status === 'completed' &&
      compaction.completedId !== report.compactionId &&
      (activeId === undefined || activeId === report.compactionId)
    ) {
      compaction.completedId = report.compactionId
      compaction.completedThrough = compaction.messageOrder?.size
      compaction.noticeOrder = undefined
    }
    if (report.status === 'cancelled') {
      // A start can arrive after its cancellation or after a patch for another ID.
      const cancelled = (compaction.cancelledIds ??= new Set())
      cancelled.add(report.compactionId)
    }
    // Agents report a failed compaction here and still end the prompt normally.
    if (report.status === 'failed') {
      recordCompactionFailure(compaction, {
        stopReason: 'error',
        failureDetail: report.error ?? undefined
      })
    }
    return true
  }
  if (update.sessionUpdate === 'agent_message_chunk') {
    if (update.content.type === 'text') {
      compaction.reply += compaction.reply ? update.content.text : update.content.text.trimStart()
    }
    return true
  }
  return update.sessionUpdate === 'agent_thought_chunk'
}

/** Absorbs compaction output; true suppresses rendering the frame. */
export function absorbAcpCompactionFrame(
  prompt: { compaction?: AcpCompaction; durationMs?: number },
  extension: AcpCompactionFrame | undefined,
  update: SessionUpdate | undefined,
  dialect: Pick<AcpDialect, 'compactionUpdate' | 'compactionUsageIsStale'>
): boolean {
  const { compaction } = prompt
  if (!compaction) {
    return false
  }
  if (dialect.compactionUsageIsStale) {
    if (update?.sessionUpdate === 'usage_update') {
      return true
    }
  } else if (extension?.usage?.used || update?.sessionUpdate === 'usage_update') {
    compaction.usageReported = true
  }
  const failure = extension?.failure ?? extension?.end
  const detail = extension?.failureDetail ?? failure?.failureDetail
  if (detail || (failure && acpStopReasonFailed(failure.stopReason))) {
    recordCompactionFailure(compaction, {
      ...failure,
      stopReason: failure?.stopReason ?? 'error',
      failureDetail: detail
    })
  }
  const end = extension?.end
  if (end) {
    prompt.durationMs = end.durationMs
    return true
  }
  if (extension?.failure || extension?.failureDetail) {
    return true
  }
  return update !== undefined && readAcpCompactionUpdate(compaction, update, dialect)
}

export function acpCompactionEnd(
  input: AcpTurnEnding & {
    compaction: AcpCompaction
    turn: string
    thread: string
    dialect: AcpDialect
    agentName?: string
    failures: Pick<AcpTurnFailures, 'write'>
  }
): ProviderTimelineEvent[] {
  const { compaction, turn, stopReason } = input
  // The host's command turn has no provider key.
  const join = { thread: input.thread }
  const end = (outcome?: 'success' | 'failure' | 'cancellation'): ProviderTimelineEvent => ({
    type: 'turn.end',
    at: input.at,
    state: outcome === 'cancellation' || outcome === undefined ? 'interrupted' : 'completed',
    ...(outcome === undefined ? {} : { outcome }),
    ...(input.durationMs === undefined ? {} : { durationMs: input.durationMs })
  })
  const reply =
    stopReason === 'end_turn' ? input.dialect.compactionReply?.(compaction.reply) : undefined
  if (reply?.outcome === 'skipped') {
    const text = providerDiagnostic(reply.detail, 'person')?.text ?? 'Nothing to compact'
    return [
      {
        type: 'item.close',
        item: `compaction:${turn}`,
        body: {
          kind: 'status',
          tone: 'warning',
          text,
          presentation: AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION
        },
        join
      },
      end('success')
    ]
  }
  const cancelled =
    compaction.startedId !== undefined &&
    compaction.cancelledIds?.has(compaction.startedId) === true
  const failed = acpStopReasonFailed(stopReason)
  if (failed) {
    // After a matched cancellation only the RPC itself can establish a provider failure.
    compaction.failure = mergeAcpTurnFailureEvidence(
      cancelled ? undefined : compaction.failure,
      input
    )
  }
  // A provider can report a failure in-band and still acknowledge the command normally.
  if (
    (failed || (stopReason === 'end_turn' && !cancelled)) &&
    compaction.failure &&
    acpProviderFailed(compaction.failure)
  ) {
    return [
      ...input.failures.write(turn, compaction.failure, join, failed ? stopReason : 'error'),
      end('failure')
    ]
  }
  const words = reply?.detail ?? (compaction.failure?.text || input.failureDetail)
  const detail = words === undefined ? undefined : providerDiagnostic(words, 'person')
  const tokens = input.dialect.compactionReplyTokens?.(compaction.reply)
  const completed =
    compaction.completedId !== undefined &&
    compaction.completedId !== compaction.completionAtNotice &&
    (compaction.startedId === undefined || compaction.completedId === compaction.startedId)
  const endedNormally =
    stopReason === 'end_turn' && reply === undefined && !compaction.failure && !cancelled
  const unconfirmed =
    endedNormally &&
    !completed &&
    ((input.dialect.compactCommandIsOptional && compaction.reply !== '') ||
      (compaction.completionAtNotice !== undefined && !tokens))
  const verdict = structuredCompactionOutcome({
    compacted: endedNormally && !unconfirmed,
    interruptRequested: stopReason === 'cancelled' || cancelled,
    failed: unconfirmed ? null : { detail }
  })
  if (verdict.outcome === 'cancellation') {
    return [end(input.cancel === 'close' ? undefined : 'cancellation')]
  }
  const failure = verdict.failure
  const body =
    verdict.outcome === 'success' || !failure
      ? agentSessionCompactionRow(tokens?.tokensBefore, tokens?.tokensAfter)
      : {
          kind: 'status' as const,
          ...agentSessionFailureWords(failure, {
            surface: 'row',
            ...(input.agentName === undefined ? {} : { agentName: input.agentName })
          }),
          tone: 'error' as const
        }
  // The pre-compaction count is stale; it stays unknown until the agent restates it.
  const used =
    verdict.outcome === 'success' && !compaction.usageReported
      ? compactedUsage(tokens?.tokensAfter, input.at)
      : undefined
  return [
    { type: 'item.close', item: `compaction:${turn}`, body, join },
    ...(used ? [{ type: 'context.usage' as const, usage: { used }, join }] : []),
    end(verdict.outcome)
  ]
}

function compactedUsage(tokens: number | undefined, at: number): AgentSessionContextUsed {
  return tokens === undefined ? { kind: 'unknown', capturedAt: at } : acpUsedEstimate(tokens, at)
}
