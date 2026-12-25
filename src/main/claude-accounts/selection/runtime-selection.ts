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
    const nextPick = by ? { id: accountId, by } : selection.hostPick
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
  return withMatchingHostPick(host, nextWsl, selection.hostPick)
}

export function pruneInvalidClaudeRuntimeSelection(
  selection: ClaudeManagedAccountRuntimeSelection,
  accounts: ClaudeManagedAccount[]
): ClaudeManagedAccountRuntimeSelection {
  const hostAccount = selection.host
    ? accounts.find((account) => account.id === selection.host)
    : null
  const nextWsl: Record<string, string | null> = {}
  for (const [distroKey, accountId] of Object.entries(selection.wsl)) {
    if (!accountId) {
      nextWsl[distroKey] = null
      continue
    }
    const account = accounts.find((entry) => entry.id === accountId)
    nextWsl[distroKey] =
      account &&
      account.managedAuthRuntime === 'wsl' &&
      getClaudeWslSelectionKey(account.wslDistro) === getClaudeWslSelectionKey(distroKey)
        ? accountId
        : null
  }
  const host = hostAccount && hostAccount.managedAuthRuntime !== 'wsl' ? selection.host : null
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

export function findClaudeAccount(
  settings: Pick<GlobalSettings, 'claudeManagedAccounts'>,
  accountId: string
): ClaudeManagedAccount | undefined {
  return settings.claudeManagedAccounts.find((account) => account.id === accountId)
}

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
