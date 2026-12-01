import type {
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState,
  CodexManagedAccountSummary,
  CodexRateLimitAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import {
  getClaudeOrganizationLabel,
  getManagedAccountInlineLabel
} from '../../shared/agent-accounts/managed-account-display-names'
import type {
  InactiveAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getUsageWindowSections,
  type UsageWindowSection
} from '../../shared/agent-usage/display/usage-provider-windows'
import { getSelectedClaudeAccountIdForTarget } from '../../main/claude-accounts/selection/runtime-selection'
import { getSelectedCodexAccountIdForTarget } from '../../main/codex-accounts/account-management/runtime-selection'

export type AccountUsageAgent = ProviderRateLimits['provider']

type SingleAccountAgent = Exclude<AccountUsageAgent, 'claude' | 'codex'>

// `satisfies` makes a provider added to ProviderRateLimits fail the typecheck until it is listed here.
const SINGLE_ACCOUNT_STATE_KEYS = {
  'opencode-go': 'opencodeGo',
  kimi: 'kimi',
  antigravity: 'antigravity',
  minimax: 'minimax',
  grok: 'grok',
  cursor: 'cursor',
  zcode: 'zcode',
  muse: 'muse'
} as const satisfies Record<SingleAccountAgent, keyof RateLimitState>

function isSingleAccountAgent(key: string): key is SingleAccountAgent {
  return Object.hasOwn(SINGLE_ACCOUNT_STATE_KEYS, key)
}

/** Every agent the command reports, in output order. */
export const ACCOUNT_USAGE_AGENTS: readonly AccountUsageAgent[] = [
  'claude',
  'codex',
  ...Object.keys(SINGLE_ACCOUNT_STATE_KEYS).filter(isSingleAccountAgent)
]

export type AccountUsageWindow = {
  /** Stable window id for scripts: session, weekly, fableWeekly, monthly, plan, mcp, or bucket. */
  kind: UsageWindowSection['kind']
  /** Short display name, e.g. `5h`, `7d`, `fable 7d`, or a bucket's model name. */
  name: string
  usedPercent: number
  windowMinutes: number
  resetsAt: string | null
}

export type AccountUsageRow = {
  agent: AccountUsageAgent
  /** Managed account id; null for the provider's system-default login. */
  accountId: string | null
  label: string | null
  /** Sign-in email when the host knows it; the stable identity behind a user-given label. */
  email: string | null
  active: boolean
  status: 'ok' | 'unavailable'
  /** Why usage is unavailable; on an ok row, the last refresh failure behind stale windows. */
  error: string | null
  windows: AccountUsageWindow[]
  updatedAt: string | null
}

export type AccountsUsageSnapshot = {
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState
}

type RowIdentity = Pick<AccountUsageRow, 'accountId' | 'label' | 'email' | 'active'>
type ManagedAccount = ClaudeManagedAccountSummary | CodexManagedAccountSummary

const SYSTEM_DEFAULT_LABEL = 'System default'
const NOT_READ_YET = 'No usage read yet; run with --fresh.'
// The host reads a provider's unselected accounts at most once a minute and caches nothing for a failed read,
// so --fresh can still leave a row unread.
const NOT_READ_AFTER_FRESH =
  'No usage read yet: the host reads unselected accounts at most once a minute, or this read failed. Try again in a minute.'
// The selected account is always re-read by --fresh, so the one-minute limit does not apply to it.
const SELECTED_NOT_READ_AFTER_FRESH =
  'No usage read yet: the host has not read this account, or the read failed. Try again shortly.'
const BEING_READ = 'Usage is still being read; try again shortly.'
// Same wording as `orca account list` for an account whose saved login is gone.
const NEEDS_SIGN_IN = 'Sign in again in Orca Settings > AI Provider Accounts.'

function isoTime(ms: number | null | undefined): string | null {
  return ms ? new Date(ms).toISOString() : null
}

function durationName(minutes: number): string {
  if (minutes % 1440 === 0) {
    return `${minutes / 1440}d`
  }
  if (minutes % 60 === 0) {
    return `${minutes / 60}h`
  }
  return `${minutes}m`
}

/** Display name for one popover section; time windows are named by their length so `5h` reads as it does in the app. */
function sectionName(section: UsageWindowSection, window: RateLimitWindow): string {
  switch (section.kind) {
    case 'bucket':
      return section.name
    case 'fableWeekly':
      return `fable ${durationName(window.windowMinutes)}`
    case 'plan':
    case 'mcp':
      return section.kind
    case 'session':
    case 'weekly':
    case 'monthly':
      return durationName(window.windowMinutes)
  }
}

/** The windows the status-bar Usage popover shows for this reading, in its order, without empty placeholders. */
function usageWindows(limits: ProviderRateLimits): AccountUsageWindow[] {
  const windows: AccountUsageWindow[] = []
  for (const section of getUsageWindowSections(limits)) {
    const { window } = section
    if (window) {
      windows.push({
        kind: section.kind,
        name: sectionName(section, window),
        usedPercent: window.usedPercent,
        windowMinutes: window.windowMinutes,
        resetsAt: isoTime(window.resetsAt)
      })
    }
  }
  return windows
}

/** One row from a reading; a reading without windows becomes `unavailable` with the provider's error or `missingReason`. */
function row(
  agent: AccountUsageAgent,
  limits: ProviderRateLimits | null,
  identity: RowIdentity,
  missingReason: string
): AccountUsageRow {
  const windows = limits ? usageWindows(limits) : []
  const reason = limits?.status === 'fetching' ? BEING_READ : missingReason
  return {
    agent,
    ...identity,
    status: windows.length > 0 ? 'ok' : 'unavailable',
    error: limits?.error ?? (windows.length > 0 ? null : reason),
    windows,
    updatedAt: isoTime(limits?.updatedAt)
  }
}

function targetLabel(target: RateLimitRuntimeTarget): string {
  return target.runtime === 'host' ? 'host' : `WSL ${target.wslDistro ?? 'default distro'}`
}

/** The account's display label; adds the Claude organization when another account shares the email. */
function accountLabel(account: ManagedAccount, accounts: readonly ManagedAccount[]): string {
  const label = getManagedAccountInlineLabel(account)
  const sharesEmail = accounts.some(
    (other) => other.id !== account.id && other.email === account.email
  )
  const organization =
    sharesEmail && 'authMethod' in account ? getClaudeOrganizationLabel(account) : null
  return organization ? `${label} · ${organization}` : label
}

type ProviderAccounts = {
  agent: 'claude' | 'codex'
  state: ClaudeRateLimitAccountsState | CodexRateLimitAccountsState
  /** The account whose usage `active` holds: the selection for the rate-limit target. */
  targetAccountId: string | null
  target: RateLimitRuntimeTarget
  active: ProviderRateLimits | null
  inactive: readonly InactiveAccountUsage[]
  /** The host's System default login; only reported when the rate-limit target is the host. */
  systemDefaultEmail: string | null
}

type UnreadReasons = { selected: string; unselected: string }

/** One row per managed account, so accounts whose usage was never read still show up. */
function managedAccountRows(provider: ProviderAccounts, unread: UnreadReasons): AccountUsageRow[] {
  const { agent, state, targetAccountId, target, active } = provider
  const selectedIds = new Set([
    state.activeAccountId,
    state.activeAccountIdsByRuntime?.host,
    ...Object.values(state.activeAccountIdsByRuntime?.wsl ?? {})
  ])
  const cached = new Map(provider.inactive.map((entry) => [entry.accountId, entry]))
  const rows: AccountUsageRow[] = []
  if (targetAccountId === null && active) {
    const identity = {
      accountId: null,
      label: SYSTEM_DEFAULT_LABEL,
      // Why: the snapshot names only the host's System default login, not a WSL distro's.
      email: target.runtime === 'host' ? provider.systemDefaultEmail : null,
      active: true
    }
    rows.push(row(agent, active, identity, unread.selected))
  }
  for (const account of state.accounts) {
    const identity = {
      accountId: account.id,
      label: accountLabel(account, state.accounts),
      email: account.email
    }
    const needsSignIn = 'needsSignIn' in account && account.needsSignIn === true
    if (account.id === targetAccountId) {
      // Why: an account with no saved login was not the one read, so its windows are not shown (as in the app).
      rows.push(
        needsSignIn
          ? row(agent, null, { ...identity, active: true }, NEEDS_SIGN_IN)
          : row(agent, active, { ...identity, active: true }, unread.selected)
      )
      continue
    }
    const entry = cached.get(account.id)
    // Orca reads usage for the rate-limit target's selection and for unselected accounts only.
    const missingReason = needsSignIn
      ? NEEDS_SIGN_IN
      : selectedIds.has(account.id)
        ? `Selected on another runtime; Orca reads usage for the ${targetLabel(target)} selection only.`
        : entry?.isFetching
          ? BEING_READ
          : unread.unselected
    rows.push(
      row(
        agent,
        entry?.rateLimits ?? null,
        { ...identity, active: selectedIds.has(account.id) },
        missingReason
      )
    )
  }
  return rows
}

/** Flattens the host's accounts snapshot into one usage row per agent account. */
export function buildAccountUsageRows(
  snapshot: AccountsUsageSnapshot,
  { fresh = false }: { fresh?: boolean } = {}
): AccountUsageRow[] {
  const { claude, codex, rateLimits } = snapshot
  const unread: UnreadReasons = fresh
    ? { selected: SELECTED_NOT_READ_AFTER_FRESH, unselected: NOT_READ_AFTER_FRESH }
    : { selected: NOT_READ_YET, unselected: NOT_READ_YET }
  // The active usage snapshot belongs to the account selected for the rate-limit target, which may be a WSL distro.
  const claudeTargetAccountId = getSelectedClaudeAccountIdForTarget(
    {
      activeClaudeManagedAccountId: claude.activeAccountId,
      activeClaudeManagedAccountIdsByRuntime: claude.activeAccountIdsByRuntime
    },
    rateLimits.claudeTarget
  )
  const codexTargetAccountId = getSelectedCodexAccountIdForTarget(
    {
      activeCodexManagedAccountId: codex.activeAccountId,
      activeCodexManagedAccountIdsByRuntime: codex.activeAccountIdsByRuntime
    },
    rateLimits.codexTarget
  )
  const rows: AccountUsageRow[] = [
    ...managedAccountRows(
      {
        agent: 'claude',
        state: claude,
        targetAccountId: claudeTargetAccountId,
        target: rateLimits.claudeTarget,
        active: rateLimits.claude,
        inactive: rateLimits.inactiveClaudeAccounts,
        systemDefaultEmail: claude.systemDefaultEmail ?? null
      },
      unread
    ),
    ...managedAccountRows(
      {
        agent: 'codex',
        state: codex,
        targetAccountId: codexTargetAccountId,
        target: rateLimits.codexTarget,
        active: rateLimits.codex,
        inactive: rateLimits.inactiveCodexAccounts,
        systemDefaultEmail: codex.systemDefault?.email ?? null
      },
      unread
    )
  ]
  for (const key of Object.values(SINGLE_ACCOUNT_STATE_KEYS)) {
    const limits = rateLimits[key]
    if (limits) {
      const identity = { accountId: null, label: null, email: null, active: true }
      rows.push(row(limits.provider, limits, identity, 'No usage reported.'))
    }
  }
  return rows
}
