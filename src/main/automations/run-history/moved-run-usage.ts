import type { AutomationRun, AutomationRunUsage } from '#shared/automations/history/automation-run'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

/** A chat that changed agents starts a new Claude session, which misses what the earlier agent used.
 *  A move to another Claude model keeps its session, and a reused chat's own turn is counted whole. */
export function withoutPartialClaudeUsage(
  run: AutomationRun,
  usage: AutomationRunUsage,
  claudeChatTurn: AutomationUsageInput['claudeChatTurn']
): AutomationRunUsage {
  if (
    usage.provider !== 'claude' ||
    usage.status !== 'known' ||
    claudeChatTurn ||
    run.sessionKind !== 'chat' ||
    !run.chatSessionId ||
    readAgentSessionRecordStore()?.getRecord(run.chatSessionId)?.providerSwitchedAtFence ===
      undefined
  ) {
    return usage
  }
  return {
    status: 'unavailable',
    provider: 'claude',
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
    unavailableMessage: 'This run changed agents, so Claude usage covers only part of it.'
  }
}
