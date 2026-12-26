import { manualAccountMovesEnabled } from '../../runtime/agent-session/launch/structured-agent-account-route'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { resolveClaudeRuntimeSelection } from '../../../shared/claude-runtime-selection'
import {
  withMatchingHostPick,
  type ClaudeManagedAccount,
  type ClaudeManagedAccountRuntimeSelection,
  type ClaudeRateLimitAccountsState,
  type HostAccountPickCause
} from '../../../shared/agent-accounts/managed-account-types'

export type ClaudeAccountSelectionTarget = {
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
}

export type NormalizedClaudeAccountSelectionTarget = {
  runtime: 'host' | 'wsl'
  wslDistro: string | null
}

export function normalizeClaudeAccountSelectionTarget(
  target?: ClaudeAccountSelectionTarget | null
): NormalizedClaudeAccountSelectionTarget {
  if (target?.runtime === 'wsl') {
    return {
      runtime: 'wsl',
      wslDistro: normalizeWslDistro(target.wslDistro)
    }
  }
  return { runtime: 'host', wslDistro: null }
}

export function normalizeClaudeRuntimeSelection(
  settings: Partial<
    Pick<GlobalSettings, 'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'>
  >
): ClaudeManagedAccountRuntimeSelection {
  const host =
    settings.activeClaudeManagedAccountIdsByRuntime?.host ??
    settings.activeClaudeManagedAccountId ??
    null
  return withMatchingHostPick(
    host,
    { ...settings.activeClaudeManagedAccountIdsByRuntime?.wsl },
    settings.activeClaudeManagedAccountIdsByRuntime?.hostPick
  )
}

export function getSelectedClaudeAccountIdForTarget(
  settings: Partial<
    Pick<GlobalSettings, 'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'>
  >,
  target?: ClaudeAccountSelectionTarget | null
): string | null {
  const result = resolveClaudeRuntimeSelection(
    normalizeClaudeRuntimeSelection(settings),
    normalizeClaudeAccountSelectionTarget(target)
  )
  return result.kind === 'selected' ? result.accountId : null
}

export function setSelectedClaudeAccountIdForTarget(
  selection: ClaudeManagedAccountRuntimeSelection,
  accountId: string | null,
  target?: ClaudeAccountSelectionTarget | null,
  by?: HostAccountPickCause
): ClaudeManagedAccountRuntimeSelection {
  const normalizedTarget = normalizeClaudeAccountSelectionTarget(target)
  if (normalizedTarget.runtime === 'host') {
    const keep = by === 'person' && manualAccountMovesEnabled('claude')
    const nextPick =
      !by || (keep && selection.host === accountId)
        ? selection.hostPick
        : { id: accountId, by, ...(keep ? { keep: true } : {}) }
    return withMatchingHostPick(accountId, { ...selection.wsl }, nextPick)
  }
  if (accountId === null && normalizedTarget.wslDistro === null) {
    return withMatchingHostPick(
      selection.host,
      Object.fromEntries(Object.keys(selection.wsl).map((key) => [key, null])),
      selection.hostPick
    )
  }
  const wsl = { ...selection.wsl }
  const matches = matchingWslSelectionKeys(wsl, normalizedTarget.wslDistro)
  // Retain saved spelling for older clients; an explicit switch reconciles existing aliases.
  for (const key of matches.length > 0 ? matches : [normalizedTarget.wslDistro ?? '__default__']) {
    wsl[key] = accountId
  }
  return withMatchingHostPick(selection.host, wsl, selection.hostPick)
}

export function removeClaudeAccountIdFromSelection(
  selection: ClaudeManagedAccountRuntimeSelection,
  accountId: string
): ClaudeManagedAccountRuntimeSelection {
  const nextWsl: Record<string, string | null> = {}
  for (const [distro, selectedId] of Object.entries(selection.wsl)) {
    nextWsl[distro] = selectedId === accountId ? null : selectedId
  }
  const host = selection.host === accountId ? null : selection.host
  const pick = selection.hostPick
  const kept = selection.host === accountId && pick?.id === accountId && pick.keep
  const next = kept && manualAccountMovesEnabled('claude') ? { ...pick, id: null } : pick
  return withMatchingHostPick(host, nextWsl, next)
}

function matchesTarget(
  account: Pick<ClaudeManagedAccount, 'managedAuthRuntime' | 'wslDistro'>,
  target: ClaudeAccountSelectionTarget,
  allowMissingWslDistro = false
): boolean {
  return target.runtime === 'wsl'
    ? account.managedAuthRuntime === 'wsl' &&
        ((allowMissingWslDistro && !normalizeWslDistro(account.wslDistro)) ||
          getClaudeWslSelectionKey(account.wslDistro) ===
            getClaudeWslSelectionKey(target.wslDistro))
    : account.managedAuthRuntime !== 'wsl'
}

export function findSelectedClaudeAccount(
  settings: Pick<GlobalSettings, 'claudeManagedAccounts'> &
    Parameters<typeof getSelectedClaudeAccountIdForTarget>[0],
  target: ClaudeAccountSelectionTarget
): ClaudeManagedAccount | undefined {
  const id = getSelectedClaudeAccountIdForTarget(settings, target)
  const account = id ? findClaudeAccount(settings, id) : undefined
  return account && matchesTarget(account, target, true) ? account : undefined
}

export function pruneInvalidClaudeRuntimeSelection(
  selection: ClaudeManagedAccountRuntimeSelection,
  accounts: ClaudeManagedAccount[]
): ClaudeManagedAccountRuntimeSelection {
  const valid = (id: string | null | undefined, target: ClaudeAccountSelectionTarget) => {
    const account = id ? findClaudeAccount({ claudeManagedAccounts: accounts }, id) : undefined
    return account && matchesTarget(account, target) ? account.id : null
  }
  const nextWsl: Record<string, string | null> = {}
  for (const [distroKey, accountId] of Object.entries(selection.wsl)) {
    nextWsl[distroKey] = valid(accountId, { runtime: 'wsl', wslDistro: distroKey })
  }
  const host = valid(selection.host, { runtime: 'host' })
  return withMatchingHostPick(host, nextWsl, selection.hostPick)
}

export function getClaudeSelectionTargetForAccount(
  account: Pick<ClaudeManagedAccount, 'managedAuthRuntime' | 'wslDistro'>
): ClaudeAccountSelectionTarget {
  if (account.managedAuthRuntime === 'wsl') {
    return { runtime: 'wsl', wslDistro: account.wslDistro ?? null }
  }
  return { runtime: 'host' }
}

export function getClaudeWslSelectionKey(wslDistro: string | null | undefined): string {
  return normalizeWslDistro(wslDistro)?.toLowerCase() ?? '__default__'
}

function matchingWslSelectionKeys(
  selection: Record<string, string | null>,
  distro: string | null
): string[] {
  const key = getClaudeWslSelectionKey(distro)
  return Object.keys(selection).filter((saved) => getClaudeWslSelectionKey(saved) === key)
}

function normalizeWslDistro(wslDistro: string | null | undefined): string | null {
  const trimmed = wslDistro?.trim()
  return trimmed ? trimmed : null
}

type AccountIndex = { byId: Map<string, ClaudeManagedAccount>; hostIds: Set<string> }
const accountIndex = new WeakMap<readonly ClaudeManagedAccount[], AccountIndex>()
const foldHostId = (id: string) => (process.platform === 'win32' ? id.toLowerCase() : id)

function indexAccounts(accounts: readonly ClaudeManagedAccount[]): AccountIndex {
  let index = accountIndex.get(accounts)
  if (!index) {
    index = { byId: new Map(), hostIds: new Set() }
    for (let i = accounts.length - 1; i >= 0; i--) {
      const account = accounts[i]
      index.byId.set(account.id, account)
      if (account.managedAuthRuntime !== 'wsl') {
        index.hostIds.add(foldHostId(account.id))
      }
    }
    accountIndex.set(accounts, index)
  }
  return index
}

export const findClaudeAccount = (
  settings: Pick<GlobalSettings, 'claudeManagedAccounts'>,
  accountId: string
): ClaudeManagedAccount | undefined =>
  settings.claudeManagedAccounts?.length
    ? indexAccounts(settings.claudeManagedAccounts).byId.get(accountId)
    : undefined

export const hasSavedHostClaudeAccount = (accounts: ClaudeManagedAccount[], id: string): boolean =>
  Boolean(accounts?.length && indexAccounts(accounts).hostIds.has(foldHostId(id)))

/** The selection for `target` as an accounts state reports it. */
export function getSelectedClaudeAccountIdInState(
  state: Pick<ClaudeRateLimitAccountsState, 'activeAccountId' | 'activeAccountIdsByRuntime'>,
  target: ClaudeAccountSelectionTarget
): string | null {
  return getSelectedClaudeAccountIdForTarget(
    {
      activeClaudeManagedAccountId: state.activeAccountId,
      activeClaudeManagedAccountIdsByRuntime: state.activeAccountIdsByRuntime
    },
    target
  )
}
