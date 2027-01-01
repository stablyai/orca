import type {
  AntigravityAccountUsage,
  InactiveAntigravityReadStatus,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { accountDistroKey, resolveRuntimeSelection } from '#shared/agent-accounts/runtime-selection'
import type { UsageProviderKey } from './usage-report'
import {
  activeAccountId,
  toReportEntry,
  unreadEntry,
  type UsageReportEntry
} from './usage-report-entry'

type SavedAccountsState = Pick<
  ClaudeRateLimitAccountsState | CodexRateLimitAccountsState,
  'activeAccountId' | 'activeAccountIdsByRuntime'
> & { accounts: { id: string }[] }

/** The saved Claude and Codex accounts `accounts.list` returns beside the readings. */
export type SavedAccounts = {
  claude?: SavedAccountsState
  codex?: SavedAccountsState
}

type ManagedProvider = 'claude' | 'codex'

// The same reasons the account switcher shows for an inactive Antigravity row without a reading.
const UNREAD_ANTIGRAVITY_REASON: Record<InactiveAntigravityReadStatus, string | null> = {
  reading: null,
  failed: "Couldn't read this account's usage",
  'sign-in-hold': 'Sign in to this account again to read its usage',
  'unsupported-sign-in': 'Usage shows only for Google sign-ins',
  'old-agy': "Update agy to read this account's usage",
  'not-read': 'Updates when this account is active'
}

/** The runtime the provider's reading covers. */
function readTarget(key: ManagedProvider, state: RateLimitState) {
  return key === 'claude' ? state.claudeTarget : state.codexTarget
}

/** The saved account selected for the runtime the reading covers, by the provider's own rules. */
function selectedAccountId(key: ManagedProvider, state: RateLimitState, saved: SavedAccounts) {
  const byRuntime = saved[key]?.activeAccountIdsByRuntime
  // As in settings, the legacy single id stands in only when no per-runtime map exists.
  const host = byRuntime ? byRuntime.host : (saved[key]?.activeAccountId ?? null)
  const target = readTarget(key, state)
  const selection = resolveRuntimeSelection(
    { host: host ?? null, wsl: byRuntime?.wsl ?? {} },
    { runtime: target?.runtime ?? 'host', wslDistro: target?.wslDistro ?? null }
  )
  return selection.kind === 'selected' ? selection.accountId : null
}

/** The account the active reading covers; null is the provider's own sign-in or an unnamed reading. */
export function readingAccountId(
  key: UsageProviderKey,
  state: RateLimitState,
  saved: SavedAccounts
): string | null {
  const limits = state[key]
  const named = activeAccountId(limits)
  if (named !== null || !limits || (key !== 'claude' && key !== 'codex')) {
    return named
  }
  // A read that fails before it opens the account, such as a missing WSL home, names no account.
  // `readingAccount` with a null id does name one: the provider's own sign-in.
  const failedUnnamed =
    limits.status === 'error' && !hasUsageData(limits) && !limits.usageMetadata?.readingAccount
  return failedUnnamed ? selectedAccountId(key, state, saved) : null
}

/** Whether a saved WSL selection key names the distro the reading covers; null means `__default__`. */
function coversWslKey(key: ManagedProvider, state: RateLimitState, savedKey: string): boolean {
  const target = readTarget(key, state)
  return (
    target?.runtime === 'wsl' && accountDistroKey(savedKey) === accountDistroKey(target.wslDistro)
  )
}

/**
 * Saved accounts with no entry yet. The host's inactive lists carry only accounts with a reading or a
 * read in flight, a cold host may not have started any, and it never reads accounts selected in WSL.
 */
function unlistedEntries(
  key: ManagedProvider,
  state: RateLimitState,
  saved: SavedAccounts,
  listed: readonly { accountId: string }[]
): UsageReportEntry[] {
  const accounts = saved[key]
  if (!accounts) {
    return []
  }
  const skip = new Set<string | null>([
    selectedAccountId(key, state, saved),
    activeAccountId(state[key]),
    ...listed.map((account) => account.accountId)
  ])
  const selection = accounts.activeAccountIdsByRuntime
  const target = readTarget(key, state)
  // Runtimes other than the one read: the host never reads their selected accounts in the background.
  // Keys the read runtime covers stay out, so an ambiguous alias isn't reported as selected elsewhere.
  const selectedIn = new Map<string | null, string>([
    ...Object.entries(selection?.wsl ?? {})
      .filter(([distro]) => !coversWslKey(key, state, distro))
      .map(([distro, id]) => [id, `in WSL ${distro}`] as const),
    ...(target?.runtime === 'wsl' ? [[selection?.host ?? null, 'on the host'] as const] : [])
  ])
  return accounts.accounts
    .filter((account) => !skip.has(account.id))
    .map((account) => {
      const runtime = selectedIn.get(account.id)
      return unreadEntry(
        key,
        { accountId: account.id, active: false, selected: null },
        {
          fetching: false,
          error: runtime ? `Selected ${runtime}, which this reading doesn't cover` : null
        }
      )
    })
}

/** Whether the roster names a selection; older hosts omit `selected` on every account. */
function antigravitySelected(
  roster: readonly AntigravityAccountUsage[],
  account: AntigravityAccountUsage
): boolean | null {
  return roster.some((row) => row.selected) ? account.selected === true : null
}

export function inactiveEntries(
  key: UsageProviderKey,
  state: RateLimitState,
  saved: SavedAccounts,
  now: number,
  activeId: string | null
): UsageReportEntry[] {
  if (key === 'claude' || key === 'codex') {
    const accounts = key === 'claude' ? state.inactiveClaudeAccounts : state.inactiveCodexAccounts
    // The host lists every Codex account when a WSL target names no distro, the active one too.
    const read = accounts
      .filter((account) => account.accountId !== activeId)
      .map((account) => {
        const entryAccount = { accountId: account.accountId, active: false, selected: null }
        return account.rateLimits
          ? toReportEntry(account.rateLimits, entryAccount, now)
          : unreadEntry(key, entryAccount, { fetching: account.isFetching, error: null })
      })
    return [...read, ...unlistedEntries(key, state, saved, accounts)]
  }
  if (key !== 'antigravity') {
    return []
  }
  const roster = state.antigravityAccounts ?? []
  const reads = new Map(
    (state.inactiveAntigravityReads ?? []).map((read) => [read.accountId, read.status])
  )
  return roster
    .filter((account) => !account.active)
    .map((account) => {
      const entryAccount = {
        accountId: account.accountId,
        active: false,
        selected: antigravitySelected(roster, account)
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
export function antigravityActiveSelected(
  state: RateLimitState,
  accountId: string | null
): boolean | null {
  const selected = (state.antigravityAccounts ?? []).find((account) => account.selected)
  // A live reading that names no account can't be matched against the selection.
  return selected && accountId !== null ? selected.accountId === accountId : null
}

/**
 * The active saved account while its reading can't be shown yet, such as a cold first read. The
 * status bar hides that reading and the inactive lists leave the account out, so it would vanish.
 */
export function pendingActiveEntry(
  key: UsageProviderKey,
  state: RateLimitState,
  saved: SavedAccounts
): UsageReportEntry | null {
  const limits = state[key]
  const read = { fetching: limits?.status === 'fetching', error: limits?.error ?? null }
  if (key === 'claude' || key === 'codex') {
    const accountId = activeAccountId(limits) ?? selectedAccountId(key, state, saved)
    return accountId ? unreadEntry(key, { accountId, active: true, selected: null }, read) : null
  }
  if (key !== 'antigravity') {
    return null
  }
  const roster = state.antigravityAccounts ?? []
  const live = roster.find((account) => account.active)
  if (!live) {
    return null
  }
  const account = {
    accountId: live.accountId,
    active: true,
    selected: antigravitySelected(roster, live)
  }
  // The roster's cached reading may belong to the outgoing account during a switch, so don't show it.
  return unreadEntry('antigravity', account, read)
}
