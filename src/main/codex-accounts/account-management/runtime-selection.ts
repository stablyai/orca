import {
  resolveRuntimeSelection,
  selectWslAccount,
  accountDistroKey
} from '#shared/agent-accounts/runtime-selection'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { manualAccountMovesEnabled } from '../../runtime/agent-session/launch/structured-agent-account-route'
import {
  withMatchingHostPick,
  type CodexManagedAccount,
  type CodexManagedAccountRuntimeSelection,
  type HostAccountPickCause
} from '#shared/agent-accounts/managed-account-types'
// Share lane keys so renderer switch guards agree with launch routing.
import {
  getWslSelectionKey,
  normalizeCodexAccountSelectionTarget,
  type CodexAccountSelectionTarget
} from '#shared/agent-accounts/codex/codex-selection-lane'

export type CodexAccountSelectionSettings = Partial<
  Pick<GlobalSettings, 'activeCodexManagedAccountId' | 'activeCodexManagedAccountIdsByRuntime'>
>

export function normalizeCodexRuntimeSelection(
  settings: CodexAccountSelectionSettings
): CodexManagedAccountRuntimeSelection {
  const host =
    settings.activeCodexManagedAccountIdsByRuntime?.host ??
    settings.activeCodexManagedAccountId ??
    null
  return withMatchingHostPick(
    host,
    { ...settings.activeCodexManagedAccountIdsByRuntime?.wsl },
    settings.activeCodexManagedAccountIdsByRuntime?.hostPick
  )
}

export function findCodexAccount(
  accounts: CodexManagedAccount[],
  accountId: string | null
): CodexManagedAccount | null {
  if (!accountId) {
    return null
  }
  return accounts.find((account) => account.id === accountId) ?? null
}

export function getSelectedCodexAccountIdForTarget(
  settings: CodexAccountSelectionSettings,
  target?: CodexAccountSelectionTarget | null
): string | null {
  const selection = normalizeCodexRuntimeSelection(settings)
  const normalizedTarget = normalizeCodexAccountSelectionTarget(target)
  const result = resolveRuntimeSelection(selection, normalizedTarget)
  return result.kind === 'selected' ? result.accountId : null
}

export function setSelectedCodexAccountIdForTarget(
  selection: CodexManagedAccountRuntimeSelection,
  accountId: string | null,
  target?: CodexAccountSelectionTarget | null,
  by?: HostAccountPickCause,
  write: 'switch' | 'registration' = 'switch'
): CodexManagedAccountRuntimeSelection {
  const normalizedTarget = normalizeCodexAccountSelectionTarget(target)
  if (normalizedTarget.runtime === 'host') {
    const keep = by === 'person' && manualAccountMovesEnabled('codex')
    return withMatchingHostPick(accountId, { ...selection.wsl }, selection.hostPick, by, keep)
  }
  if (write === 'registration' && !by) {
    const current = resolveRuntimeSelection(selection, normalizedTarget)
    if (current.kind === 'conflict' || current.accountId === accountId) {
      return selection
    }
  }
  if (write === 'switch' && accountId === null && normalizedTarget.wslDistro === null) {
    return withMatchingHostPick(
      selection.host,
      Object.fromEntries(Object.keys(selection.wsl).map((key) => [key, null])),
      selection.hostPick
    )
  }
  return withMatchingHostPick(
    selection.host,
    write === 'registration'
      ? { ...selection.wsl, [getWslSelectionKey(normalizedTarget.wslDistro)]: accountId }
      : selectWslAccount(selection.wsl, normalizedTarget.wslDistro, accountId),
    selection.hostPick
  )
}

export function removeCodexAccountIdFromSelection(
  selection: CodexManagedAccountRuntimeSelection,
  accountId: string
): CodexManagedAccountRuntimeSelection {
  const nextWsl: Record<string, string | null> = {}
  for (const [distro, selectedId] of Object.entries(selection.wsl)) {
    nextWsl[distro] = selectedId === accountId ? null : selectedId
  }
  const host = selection.host === accountId ? null : selection.host
  return withMatchingHostPick(host, nextWsl, selection.hostPick)
}

export function pruneInvalidCodexRuntimeSelection(
  selection: CodexManagedAccountRuntimeSelection,
  accounts: CodexManagedAccount[]
): CodexManagedAccountRuntimeSelection {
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
      account.managedHomeRuntime === 'wsl' &&
      accountDistroKey(account.wslDistro) === accountDistroKey(distroKey)
        ? accountId
        : null
  }
  const host = hostAccount && hostAccount.managedHomeRuntime !== 'wsl' ? selection.host : null
  return withMatchingHostPick(host, nextWsl, selection.hostPick)
}

export function getCodexSelectionTargetForAccount(
  account: CodexManagedAccount
): CodexAccountSelectionTarget {
  if (account.managedHomeRuntime === 'wsl') {
    return { runtime: 'wsl', wslDistro: account.wslDistro ?? null }
  }
  return { runtime: 'host' }
}
