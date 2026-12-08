import type {
  ProviderRateLimits,
  RateLimitState,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { WorkerAccountAgent } from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import type { AccountsSnapshot } from '../../agent-session/environment/runtime-account-controller'
import type { WorkerAccountCandidate } from './worker-account-pick'

type Reading = Pick<WorkerAccountCandidate, 'usedPercent' | 'exhaustedUntil'>

function windowsOf(limits: ProviderRateLimits): RateLimitWindow[] {
  return [limits.session, limits.weekly, limits.fableWeekly, limits.monthly].filter(
    (window): window is RateLimitWindow => Boolean(window)
  )
}

/** Same rule as the usage bars: a spent window whose reset already passed says nothing about now. */
function readingOf(limits: ProviderRateLimits, now: number): Reading | null {
  if (limits.status === 'unavailable' || limits.status === 'idle') {
    return null
  }
  const windows = windowsOf(limits)
  if (windows.length === 0) {
    return null
  }
  const usedPercent = Math.max(...windows.map((window) => window.usedPercent))
  const spent = windows.filter(
    (window) => window.usedPercent >= 100 && (window.resetsAt === null || window.resetsAt > now)
  )
  if (spent.length === 0) {
    return { usedPercent }
  }
  const resets = spent.map((window) => window.resetsAt)
  return {
    usedPercent,
    exhaustedUntil: resets.includes(null) ? null : Math.max(...resets.map(Number))
  }
}

/** Polled per account on this coordinator only, so one account read on two hosts is read once. */
function readingsByAccount(
  state: RateLimitState,
  agent: WorkerAccountAgent,
  now: number
): Map<string, Reading> {
  const readings = new Map<string, Reading>()
  const inactive = agent === 'claude' ? state.inactiveClaudeAccounts : state.inactiveCodexAccounts
  for (const entry of inactive) {
    const reading = entry.rateLimits ? readingOf(entry.rateLimits, now) : null
    if (reading) {
      readings.set(entry.accountId, reading)
    }
  }
  const current = state[agent]
  const owner = current?.usageMetadata?.readingAccount
  // The current reading can outlive a switch, so only its recorded account owns it.
  const reading = current && owner?.runtime === 'host' ? readingOf(current, now) : null
  if (owner?.accountId && reading) {
    readings.set(owner.accountId, reading)
  }
  return readings
}

/** Limits workers reported, kept until their reset: a reading can lag a limit a worker just hit. */
const reportedExhaustion = new Map<string, number>()

const UNKNOWN_RESET_MS = 60 * 60_000
// The longest window a provider resets on; a report never holds an account back longer.
const MAX_REPORTED_MS = 7 * 24 * 60 * 60_000

/** A worker's report, which comes from another computer: always expires, within bounds. */
export function noteAccountExhausted(
  accountId: string,
  until: number | null,
  now: number = Date.now()
): void {
  const bounded = until === null ? now + UNKNOWN_RESET_MS : Math.min(until, now + MAX_REPORTED_MS)
  if (bounded > now) {
    reportedExhaustion.set(accountId, bounded)
  }
}

function reportedUntil(accountId: string, now: number): number | undefined {
  const until = reportedExhaustion.get(accountId)
  if (until !== undefined && until <= now) {
    reportedExhaustion.delete(accountId)
    return undefined
  }
  return until
}

export function workerAccountCandidates(
  snapshot: AccountsSnapshot,
  agent: WorkerAccountAgent,
  isHeldElsewhere: (accountId: string) => boolean,
  now: number = Date.now()
): WorkerAccountCandidate[] {
  const accounts = agent === 'claude' ? snapshot.claude : snapshot.codex
  const accountIds: string[] = accounts.accounts.map((account: { id: string }) => account.id)
  // An explicit host lane wins even when it is null (System default).
  const byRuntime = accounts.activeAccountIdsByRuntime
  const selectedId = byRuntime ? byRuntime.host : accounts.activeAccountId
  const readings = readingsByAccount(snapshot.rateLimits, agent, now)
  return accountIds.map((accountId) => {
    const reading = readings.get(accountId)
    const reported = reportedUntil(accountId, now)
    if (reported !== undefined) {
      return {
        accountId,
        selected: accountId === selectedId,
        heldElsewhere: isHeldElsewhere(accountId),
        usedPercent: 100,
        exhaustedUntil: reported
      }
    }
    return {
      accountId,
      selected: accountId === selectedId,
      heldElsewhere: isHeldElsewhere(accountId),
      usedPercent: reading?.usedPercent ?? null,
      ...(reading && 'exhaustedUntil' in reading ? { exhaustedUntil: reading.exhaustedUntil } : {})
    }
  })
}
