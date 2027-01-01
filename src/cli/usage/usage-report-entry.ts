import {
  getProviderDisplayName,
  getUsageWindowSections,
  type UsageWindowSection
} from '#shared/agent-usage/display/usage-provider-windows'
import {
  getUsageWindowPace,
  type UsageWindowPace
} from '#shared/agent-usage/display/usage-window-pace'
import { validResetAt } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import type {
  ProviderRateLimits,
  ProviderRateLimitStatus
} from '#shared/agent-usage/rate-limits/rate-limit-types'

export type UsageReportWindow = {
  kind: UsageWindowSection['kind']
  /** Provider pool name; set only on `bucket` windows. */
  name?: string
  windowMinutes: number
  usedPercent: number
  remainingPercent: number
  resetsAt: string | null
  expectedRemainingPercent: number | null
  pace: UsageWindowPace | null
  resetPassed: boolean
}

/** `unread`: a saved account Orca has no reading for yet; its windows are empty. */
export type UsageReportStatus = ProviderRateLimitStatus | 'unread'

export type UsageReportEntry = {
  provider: string
  name: string
  /** Saved account id; null is the provider's own sign-in or a host that does not say. */
  accountId: string | null
  active: boolean
  /**
   * Antigravity: the saved account Orca tries to restore at launch, which can differ from the live
   * login that produced the active reading. Null for other providers and hosts that do not say.
   */
  selected: boolean | null
  status: UsageReportStatus
  /** The last reading is shown, but the latest refresh failed or is unavailable. */
  stale: boolean
  updatedAt: string | null
  error: string | null
  windows: UsageReportWindow[]
}

type EntryAccount = { accountId: string | null; active: boolean; selected: boolean | null }

function toIso(ms: number | null | undefined): string | null {
  const valid = validResetAt(ms)
  return valid === null || valid <= 0 ? null : new Date(valid).toISOString()
}

function toReportWindows(limits: ProviderRateLimits, now: number): UsageReportWindow[] {
  return getUsageWindowSections(limits).flatMap((section) => {
    const window = section.window
    if (!window) {
      return []
    }
    const reading = getUsageWindowPace(window, now)
    return [
      {
        kind: section.kind,
        ...(section.kind === 'bucket' ? { name: section.name } : {}),
        windowMinutes: window.windowMinutes,
        usedPercent: 100 - reading.remainingPercent,
        remainingPercent: reading.remainingPercent,
        resetsAt: toIso(window.resetsAt),
        expectedRemainingPercent: reading.expectedRemainingPercent,
        pace: reading.pace,
        resetPassed: reading.resetPassed
      }
    ]
  })
}

export function toReportEntry(
  limits: ProviderRateLimits,
  account: EntryAccount,
  now: number
): UsageReportEntry {
  const windows = toReportWindows(limits, now)
  // Copilot keeps `ok` and adds an error when it falls back to a cached reading.
  const refreshFailed =
    limits.status === 'error' ||
    limits.status === 'unavailable' ||
    (limits.status === 'ok' && limits.error !== null)
  return {
    provider: limits.provider,
    name: getProviderDisplayName(limits.provider),
    accountId: account.accountId,
    active: account.active,
    selected: account.selected,
    status: limits.status,
    stale: windows.length > 0 && refreshFailed,
    updatedAt: toIso(limits.updatedAt),
    error: limits.error,
    windows
  }
}

/** A saved account with no reading yet, listed so scripts see it rather than lose it. */
export function unreadEntry(
  provider: ProviderRateLimits['provider'],
  account: EntryAccount,
  read: { fetching: boolean; error: string | null }
): UsageReportEntry {
  return {
    provider,
    name: getProviderDisplayName(provider),
    accountId: account.accountId,
    active: account.active,
    selected: account.selected,
    status: read.fetching ? 'fetching' : 'unread',
    stale: false,
    updatedAt: null,
    error: read.error,
    windows: []
  }
}

export function activeAccountId(limits: ProviderRateLimits | null): string | null {
  const metadata = limits?.usageMetadata
  // A failed first read has only the slot it tried, which still names the saved account.
  return (
    metadata?.readingAccount?.accountId ??
    metadata?.account?.id ??
    metadata?.attemptedAccount?.accountId ??
    null
  )
}
