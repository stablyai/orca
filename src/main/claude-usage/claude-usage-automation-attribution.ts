import type { AutomationRunUsage } from '../../shared/automations/history/automation-run'
import type { AutomationUsageInput } from '../../shared/backend/backend-service-contract'
import type { ClaudeUsagePersistedState } from './types'
import { estimateCostUsd } from './claude-model-pricing'
import { addBillableTokens, NO_TOKENS, type ClaudeBillableTokens } from './claude-billable-tokens'
import { shouldForceAutomationUsageScan } from '../usage/provider-lifecycle/automation-usage-scan-forcing'

const AUTOMATION_ATTRIBUTION_WINDOW_MS = 5 * 60_000

type ClaudeUsageStateAccess = {
  getState: () => ClaudeUsagePersistedState
  refresh: (force: boolean) => Promise<{ lastScanError: string | null }>
  isScanning: () => boolean
}

export async function resolveAutomationRunUsage(
  input: AutomationUsageInput,
  access: ClaudeUsageStateAccess
): Promise<AutomationRunUsage> {
  const collectedAt = Date.now()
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
    collectedAt,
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

  const startedAt = input.startedAt
  const windowStart = startedAt - AUTOMATION_ATTRIBUTION_WINDOW_MS
  const windowEnd = input.completedAt + AUTOMATION_ATTRIBUTION_WINDOW_MS
  const candidates = access.getState().sessions.filter((session) => {
    const first = new Date(session.firstTimestamp).getTime()
    const last = new Date(session.lastTimestamp).getTime()
    if (!Number.isFinite(first) || !Number.isFinite(last)) {
      return false
    }
    // Why: a reused chat's session predates follow-up runs and holds their earlier turns' usage.
    if (providerSessionId) {
      return session.sessionId === providerSessionId && first >= startedAt && last <= windowEnd
    }
    if (session.sessionId === input.terminalSessionId) {
      return true
    }
    if (first < windowStart || first > windowEnd || last > windowEnd) {
      return false
    }
    return session.locationBreakdown.some((entry) => entry.worktreeId === input.worktreeId)
  })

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
  const scopedLocations = session.locationBreakdown.filter(
    (entry) => input.worktreeId !== null && entry.worktreeId === input.worktreeId
  )
  const locations = scopedLocations.length > 0 ? scopedLocations : session.locationBreakdown
  const totals = locations.reduce<ClaudeBillableTokens>(addBillableTokens, NO_TOKENS)
  const estimatedCostUsd = estimateCostUsd(session.model, totals)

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
    collectedAt,
    unavailableReason: null,
    unavailableMessage: null
  }
}
