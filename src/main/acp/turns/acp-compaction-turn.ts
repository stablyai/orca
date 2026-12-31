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
  MAX_COMPACTION_SUMMARY_LENGTH,
  agentSessionCompactionRow
} from '../../../shared/agent-session/conversation-context/agent-session-compaction'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { structuredCompactionOutcome } from '../../native-chat/agent-session-wire/operations/structured-conversation-command-outcome'
import type { AcpDialect, AcpDialectNotification, AcpTurnEnding } from '../acp-dialects/acp-dialect'
import {
  acpProviderFailed,
  acpStopReasonFailed,
  type AcpTurnFailureReport
} from './acp-turn-failure-evidence'
import type { AcpTurnFailures } from '../timeline/acp-turn-failures'
import {
  compactionResult,
  mergeCompactionFailure,
  observeCompactionResult,
  settleCompactionFailures,
  recordCompactionFailure,
  type AcpCompactionFailures
} from './acp-compaction-failures'
import { isProviderBillingRefusal } from '../acp-dialects/provider-billing-refusal'
import { acpUsedEstimate } from '../timeline/acp-context-usage'
import type { ContentBlock, SessionUpdate } from '../generated/acp-protocol.generated'

export function acpCompactPrompt(instructions?: string, command?: string): ContentBlock[] {
  return [{ type: 'text', text: agentSessionCompactCommandText(instructions, command) }]
}

/** The host's `/compact` turn, once it no longer runs. */
export function isSettledCompactionTurn(turn: string | undefined, running?: string): boolean {
  return turn?.startsWith('compact:') === true && turn !== running
}

export type AcpCompaction = AcpCompactionFailures & {
  reply: string
  replayedText?: true
  summary?: { id: string; text: string }
  cancelledId?: string
  /** The agent restated context usage during the compaction. */
  usageReported?: true
}

type AcpCompactionFrame = {
  failureDetail?: string
  failure?: AcpTurnFailureReport
  end?: Omit<AcpTurnEnding, 'at' | 'notSignedIn'>
  usage?: AgentSessionContextUsage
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
  if (
    compaction.reports &&
    !mapped?.provisionalFailure &&
    update.sessionUpdate === 'agent_message_chunk' &&
    update.content.type === 'text' &&
    update.content.text.trim()
  ) {
    // Later prose can quote an unkeyed notice, but an older message cannot quote a newer one.
    compaction.textThrough = compaction.reports.length
    compaction.textMessageThrough = Math.max(
      compaction.textMessageThrough ?? 0,
      id ? order + 1 : messages.size
    )
  }
  if (order < Math.max(compaction.completedThrough ?? 0, compaction.noticeOrder ?? 0)) {
    if (mapped?.provisionalFailure) {
      // If a later start invalidates this completion, the reply still needs confirmation.
      if (
        order < (compaction.completedThrough ?? 0) &&
        update.sessionUpdate === 'agent_message_chunk'
      ) {
        compaction.replayedText = true
      }
      return true
    }
    return readAcpCompactionUpdate(compaction, update, dialect)
  }
  if (mapped?.provisionalFailure) {
    compaction.noticeOrder = order
  }
  return false
}

/** Returns true when the update belongs to the compaction. */
function readAcpCompactionUpdate(
  compaction: AcpCompaction,
  update: SessionUpdate,
  dialect: Pick<AcpDialect, 'compactionUpdate'>
): boolean {
  if (update.sessionUpdate === 'compaction_summary_chunk') {
    if (
      update.content.type === 'text' &&
      (compaction.startedId === undefined || compaction.startedId === update.compactionId)
    ) {
      const previous = compaction.summary?.id === update.compactionId ? compaction.summary.text : ''
      compaction.summary = {
        id: update.compactionId,
        text: (previous + update.content.text).slice(0, MAX_COMPACTION_SUMMARY_LENGTH + 1)
      }
    }
    return true
  }
  const report =
    update.sessionUpdate === 'compaction_update' ? update : dialect.compactionUpdate?.(update)
  if (report) {
    observeCompactionResult(compaction, report)
    if (report.status === 'in_progress' && compaction.summary?.id !== report.compactionId) {
      compaction.summary = undefined
    }
    if (
      report.status === 'completed' &&
      report.summary?.length &&
      (compaction.startedId === undefined || report.compactionId === compaction.startedId)
    ) {
      const text = report.summary
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n')
      if (text.trim()) {
        compaction.summary = { id: report.compactionId, text }
      }
    }
    if (report.status === 'cancelled') {
      compaction.cancelledId = report.compactionId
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

/** A compaction the agent ran on its own, reported as a tool call. Its row also makes a bot's next
 *  turn restate its files. */
export function acpOwnCompaction(
  update: SessionUpdate | undefined,
  dialect: Pick<AcpDialect, 'compactionUpdate'>,
  join: ProviderTimelineJoin
): ProviderTimelineEvent[] | undefined {
  const isTool =
    update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update'
  const report = isTool ? dialect.compactionUpdate?.(update) : undefined
  if (report?.status !== 'completed') {
    return report && []
  }
  const item = `compaction:${report.compactionId}`
  return [{ type: 'item.close', item, body: agentSessionCompactionRow(), join }]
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
  const matched = compactionResult(compaction)
  const cancelled = matched === 'cancelled'
  const failed = acpStopReasonFailed(stopReason)
  let evidence = settleCompactionFailures(compaction, failed)
  if (failed) {
    // After a matched cancellation only the RPC itself can establish a provider failure.
    evidence = mergeCompactionFailure(cancelled ? undefined : evidence, input)
  }
  // A provider can report a failure in-band and still acknowledge the command normally.
  if (
    (failed || (stopReason === 'end_turn' && !cancelled)) &&
    evidence &&
    acpProviderFailed(evidence)
  ) {
    return [
      ...input.failures.write(turn, evidence, join, failed ? stopReason : 'error'),
      end('failure')
    ]
  }
  const reply =
    stopReason === 'end_turn' ? input.dialect.compactionReply?.(compaction.reply) : undefined
  if (
    reply?.outcome === 'skipped' &&
    !cancelled &&
    !isProviderBillingRefusal(evidence?.text ?? '')
  ) {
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
  const words = reply?.outcome === 'failed' ? reply.detail : evidence?.text || input.failureDetail
  const detail = words === undefined ? undefined : providerDiagnostic(words, 'person')
  const tokens = input.dialect.compactionReplyTokens?.(compaction.reply)
  const completed =
    matched && matched !== 'cancelled' && matched.reports >= (compaction.noticeThrough ?? 0)
  const endedNormally = stopReason === 'end_turn' && reply === undefined && !evidence && !cancelled
  const unconfirmed =
    endedNormally &&
    !completed &&
    ((input.dialect.compactCommandIsOptional &&
      (compaction.reply !== '' || compaction.replayedText)) ||
      (compaction.noticeThrough !== undefined && !tokens))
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
      ? agentSessionCompactionRow(
          tokens?.tokensBefore,
          tokens?.tokensAfter,
          compaction.summary?.text,
          { provider: input.agentName?.slice(0, 128) || 'ACP', measurement: 'boundary' }
        )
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
