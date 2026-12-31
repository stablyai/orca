import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import type { CodexUsagePersistedState } from './types'
import { withoutFastLabel } from './codex-model-pricing'
import { estimateCostUsd } from './codex-usage-cost-estimate'
import { shouldForceAutomationUsageScan } from '../usage/provider-lifecycle/automation-usage-scan-forcing'
import {
  isRunWorktreeEntry,
  findPinnedSessionBeforeRun,
  matchAutomationUsageSessions
} from '../usage/provider-lifecycle/automation-usage-session-match'
import { readCodexReusedChatWindowUsage } from './codex-reused-chat-window-usage'

type CodexAutomationAttributionDeps = {
  /** Read state after refresh, which may replace the persisted snapshot. */
  getState: () => CodexUsagePersistedState
  refresh: (force: boolean) => Promise<{ lastScanError: string | null }>
  isScanning: () => boolean
}

export async function resolveCodexAutomationRunUsage(
  input: AutomationUsageInput,
  deps: CodexAutomationAttributionDeps
): Promise<AutomationRunUsage> {
  const collectedAt = Date.now()
  const unavailable = (
    unavailableReason: AutomationRunUsage['unavailableReason'],
    unavailableMessage: string
  ): AutomationRunUsage => ({
    status: 'unavailable',
    provider: 'codex',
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
    collectedAt,
    unavailableReason,
    unavailableMessage
  })

  if (!deps.getState().scanState.enabled) {
    return unavailable('usage_not_enabled', 'Codex usage tracking is not enabled.')
  }
  const providerSessionId = input.providerSessionId ?? null
  if ((!input.worktreeId && !providerSessionId) || !input.startedAt || !input.completedAt) {
    return unavailable('no_matching_session', 'Run session metadata is incomplete.')
  }

  // A reused chat's thread holds earlier runs' turns, so count only this run's; no rescan needed.
  const reusedBeforeScan = findPinnedSessionBeforeRun(deps.getState().sessions, input)
  const scanState = reusedBeforeScan
    ? null
    : await deps.refresh(
        shouldForceAutomationUsageScan(
          deps.getState().scanState,
          input.completedAt,
          deps.isScanning()
        )
      )
  if (scanState?.lastScanError) {
    return unavailable('scan_failed', scanState.lastScanError)
  }

  const startedAt = input.startedAt
  const { candidates, windowEnd } = matchAutomationUsageSessions(deps.getState().sessions, {
    ...input,
    providerSessionId,
    startedAt,
    completedAt: input.completedAt
  })

  const reusedChat =
    reusedBeforeScan ??
    (candidates.length === 0 ? findPinnedSessionBeforeRun(deps.getState().sessions, input) : null)
  if (candidates.length === 0 && !reusedChat) {
    return unavailable('no_matching_session', 'No Codex usage session matched this run.')
  }
  const indexed = reusedChat ?? candidates[0]
  const session = reusedChat
    ? await readCodexReusedChatWindowUsage(reusedChat.sessionId, {
        startedAt,
        completedAt: input.completedAt
      })
    : indexed
  if (!session) {
    return unavailable('no_matching_session', "No Codex usage was logged in this run's window.")
  }
  // Why: Codex subagent threads log under their own session ids in the parent's location, so an
  // exact thread-id match would silently leave their usage out of the run.
  const sessionLocations = new Set(indexed.locationBreakdown.map((entry) => entry.locationKey))
  const hasConcurrentSession =
    providerSessionId !== null &&
    deps.getState().sessions.some((other) => {
      if (
        other.sessionId === indexed.sessionId ||
        // A thread rooted elsewhere is an unrelated chat; an unknown root may be this run's subagent.
        (other.rootSessionId && other.rootSessionId !== indexed.sessionId) ||
        !other.locationBreakdown.some((entry) => sessionLocations.has(entry.locationKey))
      ) {
        return false
      }
      const first = new Date(other.firstTimestamp).getTime()
      const last = new Date(other.lastTimestamp).getTime()
      // Why: a subagent cannot start before its run; an earlier run in the same folder can.
      return first >= startedAt && last <= windowEnd
    })
  if (candidates.length > 1 || hasConcurrentSession) {
    return unavailable(
      'ambiguous_session',
      'Multiple Codex usage sessions matched this run window.'
    )
  }

  const scopedLocations = session.locationBreakdown.filter((entry) =>
    isRunWorktreeEntry(input.worktreeId, entry)
  )
  const locations = scopedLocations.length > 0 ? scopedLocations : session.locationBreakdown
  const totals = locations.reduce(
    (acc, entry) => {
      acc.events += entry.eventCount
      acc.inputTokens += entry.inputTokens
      acc.cachedInputTokens += entry.cachedInputTokens
      acc.cacheWriteTokens += entry.cacheWriteTokens
      acc.outputTokens += entry.outputTokens
      acc.reasoningOutputTokens += entry.reasoningOutputTokens
      acc.totalTokens += entry.totalTokens
      acc.longContextInputTokens += entry.longContextInputTokens
      acc.longContextCachedInputTokens += entry.longContextCachedInputTokens
      acc.longContextCacheWriteTokens += entry.longContextCacheWriteTokens
      acc.longContextOutputTokens += entry.longContextOutputTokens
      return acc
    },
    {
      events: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 0,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    }
  )
  const scopedModelRows = session.locationModelBreakdown.filter((entry) =>
    isRunWorktreeEntry(input.worktreeId, entry)
  )
  const modelRows = scopedLocations.length > 0 ? scopedModelRows : session.modelBreakdown
  const modelLabels = [...new Set(modelRows.map((entry) => withoutFastLabel(entry.modelLabel)))]
  let estimatedCostUsd = 0
  let hasKnownCost = false
  let hasUnpricedModels = false
  if (modelRows.length > 0) {
    for (const modelRow of modelRows) {
      const cost = estimateCostUsd(modelRow.modelKey, modelRow)
      if (cost !== null) {
        hasKnownCost = true
        estimatedCostUsd += cost
      } else if (modelRow.totalTokens > 0) {
        hasUnpricedModels = true
      }
    }
  } else if (!session.hasMixedModels) {
    const cost = estimateCostUsd(session.primaryModel, totals)
    if (cost !== null) {
      hasKnownCost = true
      estimatedCostUsd += cost
    }
  }

  return {
    status: 'known',
    provider: 'codex',
    model:
      modelLabels.length === 1
        ? modelLabels[0]
        : session.hasMixedModels
          ? 'Mixed models'
          : session.primaryModel && withoutFastLabel(session.primaryModel),
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadTokens: totals.cachedInputTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    reasoningOutputTokens: totals.reasoningOutputTokens,
    totalTokens: totals.totalTokens,
    estimatedCostUsd: hasKnownCost ? estimatedCostUsd : null,
    estimatedCostSource: hasKnownCost ? 'api_equivalent' : null,
    ...(hasUnpricedModels ? { hasUnpricedModels } : {}),
    providerSessionId: session.sessionId,
    // Matched by the chat's thread id, else by a unique worktree/time-window match.
    attribution: 'provider_session_time_window',
    collectedAt,
    unavailableReason: null,
    unavailableMessage: null
  }
}
