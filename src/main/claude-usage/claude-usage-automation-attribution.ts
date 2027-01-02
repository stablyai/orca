import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import type { ClaudeUsagePersistedState, ClaudeUsageSession } from './types'
import { estimateCostUsd, withoutFastLabel } from './claude-model-pricing'
import {
  addBillableTokens,
  NO_TOKENS,
  totalClaudeTokens,
  type ClaudeBillableTokens
} from './claude-billable-tokens'
import { shouldForceAutomationUsageScan } from '../usage/provider-lifecycle/automation-usage-scan-forcing'
import {
  isRunWorktreeEntry,
  matchAutomationUsageSessions,
  pinnedSessionPredatesRun
} from '../usage/provider-lifecycle/automation-usage-session-match'

type ClaudeUsageStateAccess = {
  getState: () => ClaudeUsagePersistedState
  refresh: (force: boolean) => Promise<{ lastScanError: string | null }>
  isScanning: () => boolean
  readChatTurn?: (
    turn: NonNullable<AutomationUsageInput['claudeChatTurn']>
  ) => Promise<ClaudeUsageSession | null>
}

export type AutomationRunUsageOptions = {
  signal?: AbortSignal
  retryDelaysMs?: readonly number[]
  now?: () => number
}

const DEFAULT_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const
const RECENT_RUN_RETRY_WINDOW_MS = 30_000
const NO_MATCH = 'No Claude usage session matched this run.'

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

/** Prices each model's own tokens; tokens with no known price use the session's model. */
function estimateLocationsCostUsd(
  sessionModel: string | null,
  locations: ClaudeUsageSession['locationBreakdown']
): number | null {
  let costUsd = 0
  for (const location of locations) {
    for (const row of location.byModel ?? [{ ...location, model: sessionModel }]) {
      const rowCostUsd = estimateCostUsd(row.model, row) ?? estimateCostUsd(sessionModel, row)
      if (rowCostUsd === null) {
        return null
      }
      costUsd += rowCostUsd
    }
  }
  return costUsd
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
    collectedAt,
    unavailableReason,
    unavailableMessage
  })

  if (!access.getState().scanState.enabled) {
    return unavailable('usage_not_enabled', 'Claude usage tracking is not enabled.')
  }
  if (input.claudeChatTurn !== undefined) {
    const session = input.claudeChatTurn
      ? await readCompletedChatTurn(input.claudeChatTurn, access, options, collectedAt)
      : null
    if (!access.getState().scanState.enabled) {
      return unavailable('usage_not_enabled', 'Claude usage tracking is not enabled.')
    }
    return session
      ? knownClaudeRunUsage(session, input.worktreeId, now())
      : unavailable('no_matching_session', NO_MATCH)
  }
  const providerSessionId = input.providerSessionId ?? null
  if ((!input.worktreeId && !providerSessionId) || !input.startedAt || !input.completedAt) {
    return unavailable('no_matching_session', 'Run session metadata is incomplete.')
  }

  // Rescans only move a session's start earlier, so this run can never match.
  if (pinnedSessionPredatesRun(access.getState().sessions, input)) {
    return unavailable('no_matching_session', NO_MATCH)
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
    return unavailable('no_matching_session', NO_MATCH)
  }
  if (candidates.length > 1) {
    return unavailable(
      'ambiguous_session',
      'Multiple Claude usage sessions matched this run window.'
    )
  }

  return knownClaudeRunUsage(candidates[0], input.worktreeId, now())
}

async function readCompletedChatTurn(
  turn: NonNullable<AutomationUsageInput['claudeChatTurn']>,
  access: ClaudeUsageStateAccess,
  options: AutomationRunUsageOptions,
  collectedAt: number
): Promise<ClaudeUsageSession | null> {
  const { readChatTurn } = access
  if (!readChatTurn || options.signal?.aborted) {
    return null
  }
  const read = () => readChatTurn(turn).catch(() => null)
  let session = await read()
  if (collectedAt - turn.completedAt <= RECENT_RUN_RETRY_WINDOW_MS) {
    // Like fresh sessions, a completed turn's final reply can reach disk after the host observes it.
    for (const delayMs of options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS) {
      if (
        session ||
        !(await waitWithAbort(delayMs, options.signal)) ||
        !access.getState().scanState.enabled
      ) {
        break
      }
      session = await read()
    }
  }
  return options.signal?.aborted ? null : session
}

function knownClaudeRunUsage(
  session: ClaudeUsageSession,
  worktreeId: string | null,
  collectedAt: number
): AutomationRunUsage {
  const scopedLocations = session.locationBreakdown.filter((entry) =>
    isRunWorktreeEntry(worktreeId, entry)
  )
  const locations = scopedLocations.length > 0 ? scopedLocations : session.locationBreakdown
  const totals = locations.reduce<ClaudeBillableTokens>(addBillableTokens, NO_TOKENS)
  const estimatedCostUsd = estimateLocationsCostUsd(session.model, locations)

  return {
    status: 'known',
    provider: 'claude',
    model: session.model && withoutFastLabel(session.model),
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    reasoningOutputTokens: null,
    totalTokens: totalClaudeTokens(totals),
    estimatedCostUsd,
    estimatedCostSource: estimatedCostUsd === null ? null : 'api_equivalent',
    providerSessionId: session.sessionId,
    attribution: 'provider_session_time_window',
    collectedAt,
    unavailableReason: null,
    unavailableMessage: null
  }
}
