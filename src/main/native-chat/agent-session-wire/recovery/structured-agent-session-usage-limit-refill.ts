import { isFableModel } from '../../../../shared/agent-accounts/next-account-in-order'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getClaudeExhaustedLimits } from '../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import type { AgentSessionUsageLimitContinue } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import {
  usageLimitAttributionBindingHolds,
  usageLimitCutLaunch
} from './structured-agent-session-usage-limit-relaunch'

export function withManualRetry(
  published: AgentSessionUsageLimitContinue | undefined,
  {
    id,
    cut,
    holds,
    host,
    now
  }: {
    id: string
    cut: HostUsageLimitCut & { resetsAt: number; turnEndedAt: number }
    holds: UsageLimitAccountHolds
    host: UsageLimitSweepDeps['host']
    now: number
  }
): AgentSessionUsageLimitContinue | undefined {
  if (
    !published ||
    !cut.blockers?.length ||
    cut.resetsAt <= now ||
    holds.isSwitchedMove(id, cut) ||
    !usageLimitAttributionBindingHolds(id, host, holds.attributionBinding(id))
  ) {
    return published
  }
  const record = host.store.getRecord(id)
  const reading = holds.accountReading(id)
  return record &&
    reading &&
    reading.updatedAt === holds.latestReadingAt(id) &&
    hasRefilledUsageLimit(cut, record, reading, now)
    ? { ...published, manualReady: true }
    : published
}

function hasRefilledUsageLimit(
  cut: HostUsageLimitCut & { turnEndedAt: number },
  record: AgentSessionRecord,
  reading: ProviderRateLimits,
  now: number
): boolean {
  const meta = reading.usageMetadata
  const slot = meta?.readingAccount
  if (
    reading.provider !== record.provider ||
    reading.status !== 'ok' ||
    reading.error !== null ||
    meta?.source === 'live-session' ||
    meta?.apiKeyBilling ||
    meta?.failureKind ||
    (meta?.retryAtMs ?? 0) > now ||
    slot?.runtime !== 'host' ||
    reading.updatedAt <= cut.turnEndedAt ||
    reading.updatedAt > now ||
    now - reading.updatedAt > STALE_THRESHOLD_MS
  ) {
    return false
  }
  const launch = usageLimitCutLaunch(record, cut.fence, cut.launchAccount)
  const accountId = launch.route === 'system' ? null : launch.accountId
  if (launch.route === 'unknown' || !launch.route || accountId !== slot.accountId) {
    return false
  }

  const windows = [reading.session, reading.weekly, reading.monthly]
  if (windows.some((w) => w && w.usedPercent >= 100)) {
    return false
  }
  if (reading.provider === 'claude') {
    const model = record.options?.model
    const ordinary = model && !isFableModel(model)
    const exhausted = getClaudeExhaustedLimits(reading, now)
    if (
      (reading.claudeResetGrants?.atLimit && !exhausted.length) ||
      exhausted.some((limit) => limit !== 'seven_day_overage_included' || !ordinary)
    ) {
      return false
    }
  }
  // A near-full window can still reject a turn. Require a reset of every exact blocker.
  return (
    cut.blockers?.every((blocker) => {
      if (blocker.provider !== reading.provider || blocker.scope === 'credits') {
        return false
      }
      if (blocker.provider === 'codex') {
        return windows.some((w) => {
          if (!w || !refilled(w, now)) {
            return false
          }
          const minutes =
            w.reportedWindowMinutes === undefined ? w.windowMinutes : w.reportedWindowMinutes
          return minutes === blocker.minutes
        })
      }
      const window = {
        '5h': reading.session,
        '7d': reading.weekly,
        fableWeekly: reading.fableWeekly,
        ordinaryWeekly: null
      }[blocker.scope]
      return refilled(window, now)
    }) === true
  )
}

function refilled(window: RateLimitWindow | null | undefined, now: number): boolean {
  return window?.usedPercent === 0 && window.resetsAt !== null && window.resetsAt > now
}
