import {
  getProviderDisplayName,
  getUsageWindowSections,
  type UsageWindowSection
} from '../../shared/agent-usage/display/usage-provider-windows'
import { isProviderConfigured } from '../../shared/agent-usage/display/usage-provider-configured'
import {
  getUsageWindowPace,
  type UsageWindowPace
} from '../../shared/agent-usage/display/usage-window-pace'
import { validResetAt } from '../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import type {
  ProviderRateLimits,
  ProviderRateLimitStatus,
  RateLimitState
} from '../../shared/agent-usage/rate-limits/rate-limit-types'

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

export type UsageReportEntry = {
  provider: string
  name: string
  /** Saved account id; null is the provider's own sign-in or a host that does not say. */
  accountId: string | null
  active: boolean
  status: ProviderRateLimitStatus
  /** The last reading is shown, but the latest refresh failed or is unavailable. */
  stale: boolean
  updatedAt: string | null
  error: string | null
  windows: UsageReportWindow[]
}

export type UsageReport = {
  generatedAt: string
  providers: UsageReportEntry[]
}

// Claude, Codex and Antigravity first, as in the Usage view; the rest keep the snapshot's order.
const PROVIDER_KEYS = [
  'claude',
  'codex',
  'antigravity',
  'gemini',
  'opencodeGo',
  'kimi',
  'minimax',
  'grok',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek',
  'mistralVibe'
] as const satisfies readonly (keyof RateLimitState)[]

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

function toReportEntry(
  limits: ProviderRateLimits,
  account: { accountId: string | null; active: boolean },
  now: number
): UsageReportEntry {
  const windows = toReportWindows(limits, now)
  return {
    provider: limits.provider,
    name: getProviderDisplayName(limits.provider),
    accountId: account.accountId,
    active: account.active,
    status: limits.status,
    stale: windows.length > 0 && (limits.status === 'error' || limits.status === 'unavailable'),
    updatedAt: toIso(limits.updatedAt),
    error: limits.error,
    windows
  }
}

function activeAccountId(limits: ProviderRateLimits): string | null {
  const metadata = limits.usageMetadata
  return metadata?.readingAccount?.accountId ?? metadata?.account?.id ?? null
}

/** One entry per set-up provider reading: the active account first, then saved inactive accounts. */
export function buildUsageReport(state: RateLimitState, now: number): UsageReport {
  const providers: UsageReportEntry[] = []
  for (const key of PROVIDER_KEYS) {
    const limits = state[key]
    // Skip providers that were never set up, as the status bar does.
    if (isProviderConfigured(limits)) {
      providers.push(
        toReportEntry(limits, { accountId: activeAccountId(limits), active: true }, now)
      )
    }
    const inactive =
      key === 'claude'
        ? state.inactiveClaudeAccounts
        : key === 'codex'
          ? state.inactiveCodexAccounts
          : key === 'antigravity'
            ? (state.antigravityAccounts ?? []).filter((account) => !account.active)
            : []
    for (const account of inactive) {
      if (account.rateLimits) {
        providers.push(
          toReportEntry(account.rateLimits, { accountId: account.accountId, active: false }, now)
        )
      }
    }
  }
  return { generatedAt: new Date(now).toISOString(), providers }
}
