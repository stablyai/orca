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
  InactiveAntigravityReadStatus,
  ProviderRateLimits,
  ProviderRateLimitStatus,
  RateLimitState
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../shared/agent-accounts/managed-account-types'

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
   * Antigravity: Orca selected this account for launches, which can differ from the live login that
   * produced the active reading. Null for other providers and hosts that do not say.
   */
  selected: boolean | null
  status: UsageReportStatus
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

type EntryAccount = { accountId: string | null; active: boolean; selected: boolean | null }

function toReportEntry(
  limits: ProviderRateLimits,
  account: EntryAccount,
  now: number
): UsageReportEntry {
  const windows = toReportWindows(limits, now)
  return {
    provider: limits.provider,
    name: getProviderDisplayName(limits.provider),
    accountId: account.accountId,
    active: account.active,
    selected: account.selected,
    status: limits.status,
    stale: windows.length > 0 && (limits.status === 'error' || limits.status === 'unavailable'),
    updatedAt: toIso(limits.updatedAt),
    error: limits.error,
    windows
  }
}

// The same reasons the account switcher shows for an inactive Antigravity row without a reading.
const UNREAD_ANTIGRAVITY_REASON: Record<InactiveAntigravityReadStatus, string | null> = {
  reading: null,
  failed: "Couldn't read this account's usage",
  'sign-in-hold': 'Sign in to this account again to read its usage',
  'unsupported-sign-in': 'Usage shows only for Google sign-ins',
  'old-agy': "Update agy to read this account's usage",
  'not-read': 'Updates when this account is active'
}

/** A saved account with no reading yet, listed so scripts see it rather than lose it. */
function unreadEntry(
  provider: ProviderRateLimits['provider'],
  account: EntryAccount,
  read: { fetching: boolean; error: string | null }
): UsageReportEntry {
  return {
    provider,
    name: getProviderDisplayName(provider),
    accountId: account.accountId,
    active: false,
    selected: account.selected,
    status: read.fetching ? 'fetching' : 'unread',
    stale: false,
    updatedAt: null,
    error: read.error,
    windows: []
  }
}

function activeAccountId(limits: ProviderRateLimits): string | null {
  const metadata = limits.usageMetadata
  // A failed first read has only the slot it tried, which still names the saved account.
  return (
    metadata?.readingAccount?.accountId ??
    metadata?.account?.id ??
    metadata?.attemptedAccount?.accountId ??
    null
  )
}

type SavedAccountsState = Pick<
  ClaudeRateLimitAccountsState | CodexRateLimitAccountsState,
  'activeAccountId' | 'activeAccountIdsByRuntime'
> & { accounts: { id: string }[] }

/** The saved Claude and Codex accounts `accounts.list` returns beside the readings. */
export type SavedAccounts = {
  claude?: SavedAccountsState
  codex?: SavedAccountsState
}

/**
 * Saved accounts the host has neither read nor started reading. Its inactive lists carry only
 * accounts with a reading or a read in flight, and a cold host may not have started any.
 */
function neverReadAccountIds(
  saved: SavedAccountsState | undefined,
  listed: readonly { accountId: string }[],
  readingAccountId: string | null
): string[] {
  if (!saved) {
    return []
  }
  const selection = saved.activeAccountIdsByRuntime
  // Accounts selected on the host or in a WSL distro are active there, as the host's inactive reads treat them.
  const skip = new Set<string | null>([
    saved.activeAccountId,
    readingAccountId,
    selection?.host ?? null,
    ...Object.values(selection?.wsl ?? {}),
    ...listed.map((account) => account.accountId)
  ])
  return saved.accounts.map((account) => account.id).filter((id) => !skip.has(id))
}

function inactiveEntries(
  key: (typeof PROVIDER_KEYS)[number],
  state: RateLimitState,
  saved: SavedAccounts,
  now: number
): UsageReportEntry[] {
  if (key === 'claude' || key === 'codex') {
    const accounts = key === 'claude' ? state.inactiveClaudeAccounts : state.inactiveCodexAccounts
    const limits = state[key]
    const readingAccountId = limits ? activeAccountId(limits) : null
    const read = accounts.map((account) => {
      const entryAccount = { accountId: account.accountId, active: false, selected: null }
      return account.rateLimits
        ? toReportEntry(account.rateLimits, entryAccount, now)
        : unreadEntry(key, entryAccount, { fetching: account.isFetching, error: null })
    })
    const neverRead = neverReadAccountIds(saved[key], accounts, readingAccountId).map((accountId) =>
      unreadEntry(
        key,
        { accountId, active: false, selected: null },
        { fetching: false, error: null }
      )
    )
    return [...read, ...neverRead]
  }
  if (key !== 'antigravity') {
    return []
  }
  const reads = new Map(
    (state.inactiveAntigravityReads ?? []).map((read) => [read.accountId, read.status])
  )
  return (state.antigravityAccounts ?? [])
    .filter((account) => !account.active)
    .map((account) => {
      const entryAccount = {
        accountId: account.accountId,
        active: false,
        selected: account.selected ?? null
      }
      if (account.rateLimits) {
        return toReportEntry(account.rateLimits, entryAccount, now)
      }
      const status = reads.get(account.accountId)
      return unreadEntry('antigravity', entryAccount, {
        fetching: status === 'reading',
        error: status ? UNREAD_ANTIGRAVITY_REASON[status] : null
      })
    })
}

/** Whether the live Antigravity login is the account Orca selected for launches; null when unknown. */
function antigravityActiveSelected(
  state: RateLimitState,
  accountId: string | null
): boolean | null {
  const selected = (state.antigravityAccounts ?? []).find((account) => account.selected)
  // A live reading that names no account can't be matched against the selection.
  return selected && accountId !== null ? selected.accountId === accountId : null
}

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
    }
    providers.push(...inactiveEntries(key, state, saved, now))
  }
  return { generatedAt: new Date(now).toISOString(), providers }
}
