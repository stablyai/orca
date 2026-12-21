import type { AutomationRunUsage } from '../../shared/automations/history/automation-run'
import type { AutomationUsageInput } from '../../shared/backend/backend-service-contract'
import type { ClaudeUsageModelTokens, ClaudeUsagePersistedState } from './types'
import { estimateCostUsd } from './claude-model-pricing'
import { addBillableTokens, NO_TOKENS, type ClaudeBillableTokens } from './claude-billable-tokens'
import { shouldForceAutomationUsageScan } from '../usage/provider-lifecycle/automation-usage-scan-forcing'
import {
  isRunWorktreeEntry,
  matchAutomationUsageSessions
} from '../usage/provider-lifecycle/automation-usage-session-match'

type ClaudeUsageStateAccess = {
  getState: () => ClaudeUsagePersistedState
  refresh: (force: boolean) => Promise<{ lastScanError: string | null }>
  isScanning: () => boolean
}

export type AutomationRunUsageOptions = {
  signal?: AbortSignal
  retryDelaysMs?: readonly number[]
  now?: () => number
}

const DEFAULT_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const
const RECENT_RUN_RETRY_WINDOW_MS = 30_000

function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.resolve(false)
  }
  if (delayMs <= 0) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, delayMs)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function estimateRunCost(rows: ClaudeUsageModelTokens[], worktreeId: string | null): number | null {
  let total: number | null = null
  for (const row of rows) {
    if (worktreeId !== null && !isRunWorktreeEntry(worktreeId, row)) {
      continue
    }
    const cost = estimateCostUsd(row.model, row)
    // Run history has no way to mark a partial estimate.
    if (cost === null) {
      return null
    }
    total = (total ?? 0) + cost
  }
  return total
}

export async function resolveAutomationRunUsage(
  input: AutomationUsageInput,
  access: ClaudeUsageStateAccess,
  options: AutomationRunUsageOptions = {}
): Promise<AutomationRunUsage> {
  const now = options.now ?? Date.now
  const collectedAt = now()
  const unavailable = (
    unavailableReason: AutomationRunUsage['unavailableReason'],
    unavailableMessage: string
  ): AutomationRunUsage => ({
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
    collectedAt: now(),
    unavailableReason,
    unavailableMessage
  })

  if (!access.getState().scanState.enabled) {
    return unavailable('usage_not_enabled', 'Claude usage tracking is not enabled.')
  }
  const providerSessionId = input.providerSessionId ?? null
  if ((!input.worktreeId && !providerSessionId) || !input.startedAt || !input.completedAt) {
    return unavailable('no_matching_session', 'Run session metadata is incomplete.')
  }

  const scanState = await access.refresh(
    shouldForceAutomationUsageScan(
      access.getState().scanState,
      input.completedAt,
      access.isScanning()
    )
  )
  if (scanState.lastScanError) {
    return unavailable('scan_failed', scanState.lastScanError)
  }

  const matchInput = {
    ...input,
    providerSessionId,
    startedAt: input.startedAt,
    completedAt: input.completedAt
  }
  let { candidates } = matchAutomationUsageSessions(access.getState().sessions, matchInput)

  // Claude CLI can flush its session JSONL a few seconds after the turn completes (#30337).
  const canRetryForFlush =
    candidates.length === 0 &&
    collectedAt - input.completedAt <= RECENT_RUN_RETRY_WINDOW_MS &&
    !(
      providerSessionId &&
      access.getState().sessions.some((session) => session.sessionId === providerSessionId)
    )
  if (canRetryForFlush) {
    // Worktree fallback during retries must not pick up a newer run that started after completedAt.
    const matchRetryCandidates = (): typeof candidates => {
      const matched = matchAutomationUsageSessions(
        access.getState().sessions,
        matchInput
      ).candidates
      if (providerSessionId) {
        return matched
      }
      return matched.filter((session) => {
        const firstMs = Date.parse(session.firstTimestamp)
        return !Number.isFinite(firstMs) || firstMs <= matchInput.completedAt
      })
    }
    for (const delayMs of options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS) {
      if (!(await waitWithAbort(delayMs, options.signal))) {
        break
      }
      if (!access.getState().scanState.enabled) {
        return unavailable('usage_not_enabled', 'Claude usage tracking is not enabled.')
      }
      // Rematch before forcing a global scan: another concurrent scan may have already populated it.
      candidates = matchRetryCandidates()
      if (
        candidates.length > 0 ||
        (providerSessionId &&
          access.getState().sessions.some((session) => session.sessionId === providerSessionId))
      ) {
        break
      }
      const retryScan = await access.refresh(true)
      if (retryScan.lastScanError) {
        return unavailable('scan_failed', retryScan.lastScanError)
      }
      candidates = matchRetryCandidates()
      if (
        candidates.length > 0 ||
        (providerSessionId &&
          access.getState().sessions.some((session) => session.sessionId === providerSessionId))
      ) {
        break
      }
    }
  }

  if (candidates.length === 0) {
    return unavailable('no_matching_session', 'No Claude usage session matched this run.')
  }
  if (candidates.length > 1) {
    return unavailable(
      'ambiguous_session',
      'Multiple Claude usage sessions matched this run window.'
    )
  }

  const session = candidates[0]
  const scopedLocations = session.locationBreakdown.filter((entry) =>
    isRunWorktreeEntry(input.worktreeId, entry)
  )
  const locations = scopedLocations.length > 0 ? scopedLocations : session.locationBreakdown
  const totals = locations.reduce<ClaudeBillableTokens>(addBillableTokens, NO_TOKENS)
  const models = session.locationModelBreakdown
  const estimatedCostUsd = models
    ? estimateRunCost(models, scopedLocations.length ? input.worktreeId : null)
    : estimateCostUsd(session.model, totals)

  return {
    status: 'known',
    provider: 'claude',
    model: session.model,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    reasoningOutputTokens: null,
    totalTokens:
      totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheWriteTokens,
    estimatedCostUsd,
    estimatedCostSource: estimatedCostUsd === null ? null : 'api_equivalent',
    providerSessionId: session.sessionId,
    attribution: 'provider_session_time_window',
    collectedAt: now(),
    unavailableReason: null,
    unavailableMessage: null
  }
}
