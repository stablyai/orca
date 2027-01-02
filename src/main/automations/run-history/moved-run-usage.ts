import type { AutomationRun, AutomationRunUsage } from '#shared/automations/history/automation-run'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

/** A chat that changes agents starts a new provider session, which misses what the earlier agent
 *  used. A move to another model of the same agent keeps its session, so that count is whole. */
export function withoutPartialUsage(
  run: AutomationRun,
  usage: AutomationRunUsage,
  changedAgent: true | undefined
): AutomationRunUsage {
  if (usage.status !== 'known' || !chatChangedAgent(run, changedAgent)) {
    return usage
  }
  return {
    status: 'unavailable',
    provider: usage.provider,
    model: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: null,
    attribution: null,
    collectedAt: usage.collectedAt,
    unavailableReason: 'no_matching_session',
    unavailableMessage: 'This run changed agents, so its last agent’s usage covers only part of it.'
  }
}

/** A chat older than the run may have changed agents before it, so there the run's own watch must
 *  have followed a move. */
function chatChangedAgent(run: AutomationRun, followedMove: true | undefined): boolean {
  const record =
    run.sessionKind === 'chat' && run.chatSessionId
      ? readAgentSessionRecordStore()?.getRecord(run.chatSessionId)
      : null
  return (
    record?.providerSwitchedAtFence !== undefined &&
    (followedMove === true || record.createdAt >= run.createdAt)
  )
}
