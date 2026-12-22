import { isProviderConfigured } from '../../shared/agent-usage/display/usage-provider-configured'
import type { RateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { activeAccountId, toReportEntry, type UsageReportEntry } from './usage-report-entry'
import {
  antigravityActiveSelected,
  inactiveEntries,
  pendingActiveEntry,
  type SavedAccounts
} from './usage-report-saved'

export type { UsageReportEntry, UsageReportStatus, UsageReportWindow } from './usage-report-entry'
export type { SavedAccounts } from './usage-report-saved'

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

export type UsageProviderKey = (typeof PROVIDER_KEYS)[number]

/** One entry per set-up provider reading: the active account first, then saved inactive accounts. */
export function buildUsageReport(
  state: RateLimitState,
  now: number,
  saved: SavedAccounts = {}
): UsageReport {
  const providers: UsageReportEntry[] = []
  for (const key of PROVIDER_KEYS) {
    const limits = state[key]
    // Skip providers that were never set up, as the status bar does.
    if (isProviderConfigured(limits)) {
      const accountId = activeAccountId(limits)
      const selected = key === 'antigravity' ? antigravityActiveSelected(state, accountId) : null
      providers.push(toReportEntry(limits, { accountId, active: true, selected }, now))
    } else {
      const pending = pendingActiveEntry(key, state, saved, now)
      if (pending) {
        providers.push(pending)
      }
    }
    providers.push(...inactiveEntries(key, state, saved, now))
  }
  return { generatedAt: new Date(now).toISOString(), providers }
}
