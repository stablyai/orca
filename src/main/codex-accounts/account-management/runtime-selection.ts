import { manualAccountMovesEnabled } from '../../runtime/agent-session/launch/structured-agent-account-route'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  withMatchingHostPick,
  type CodexManagedAccount,
  type CodexManagedAccountRuntimeSelection,
  type HostAccountPickCause
} from '../../../shared/agent-accounts/managed-account-types'
// Share lane keys so renderer switch guards agree with launch routing.
import {
  getWslSelectionKey,
  normalizeCodexAccountSelectionTarget,
  type CodexAccountSelectionTarget
} from '../../../shared/agent-accounts/codex/codex-selection-lane'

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
  if (normalizedTarget.runtime === 'host') {
    return selection.host
  }
  if (normalizedTarget.wslDistro) {
    return selection.wsl[getWslSelectionKey(normalizedTarget.wslDistro)] ?? null
  }
  const selectedIds = Array.from(new Set(Object.values(selection.wsl).filter(Boolean)))
  return (
    selection.wsl[getWslSelectionKey(null)] ?? (selectedIds.length === 1 ? selectedIds[0] : null)
  )
}

export function setSelectedCodexAccountIdForTarget(
  selection: CodexManagedAccountRuntimeSelection,
  accountId: string | null,
  target?: CodexAccountSelectionTarget | null,
  by?: HostAccountPickCause
): CodexManagedAccountRuntimeSelection {
  const normalizedTarget = normalizeCodexAccountSelectionTarget(target)
  if (normalizedTarget.runtime === 'host') {
    const keep = by === 'person' && manualAccountMovesEnabled('codex')
    return withMatchingHostPick(accountId, { ...selection.wsl }, selection.hostPick, by, keep)
  }
  if (accountId === null && normalizedTarget.wslDistro === null) {
    return withMatchingHostPick(
      selection.host,
      Object.fromEntries(Object.keys(selection.wsl).map((key) => [key, null])),
      selection.hostPick
    )
  }
  return withMatchingHostPick(
    selection.host,
    {
      ...selection.wsl,
      [getWslSelectionKey(normalizedTarget.wslDistro)]: accountId
    },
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
      getWslSelectionKey(account.wslDistro) === distroKey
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
