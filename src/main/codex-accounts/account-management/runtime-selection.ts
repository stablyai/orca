import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type {
  CodexManagedAccount,
  CodexManagedAccountRuntimeSelection
} from '../../../shared/agent-accounts/managed-account-types'
// Share lane keys so renderer switch guards agree with launch routing.
import {
  getWslSelectionKey,
  normalizeCodexAccountSelectionTarget,
  type CodexAccountSelectionTarget
} from '../../../shared/agent-accounts/codex/codex-selection-lane'

export function normalizeCodexRuntimeSelection(
  settings: Partial<
    Pick<GlobalSettings, 'activeCodexManagedAccountId' | 'activeCodexManagedAccountIdsByRuntime'>
  >
): CodexManagedAccountRuntimeSelection {
  return {
    host:
      settings.activeCodexManagedAccountIdsByRuntime?.host ??
      settings.activeCodexManagedAccountId ??
      null,
    wsl: { ...settings.activeCodexManagedAccountIdsByRuntime?.wsl }
  }
}

export function getSelectedCodexAccountIdForTarget(
  settings: Partial<
    Pick<GlobalSettings, 'activeCodexManagedAccountId' | 'activeCodexManagedAccountIdsByRuntime'>
  >,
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
  target?: CodexAccountSelectionTarget | null
): CodexManagedAccountRuntimeSelection {
  const normalizedTarget = normalizeCodexAccountSelectionTarget(target)
  if (normalizedTarget.runtime === 'host') {
    return { host: accountId, wsl: { ...selection.wsl } }
  }
  if (accountId === null && normalizedTarget.wslDistro === null) {
    return {
      host: selection.host,
      wsl: Object.fromEntries(Object.keys(selection.wsl).map((key) => [key, null]))
    }
  }
  return {
    host: selection.host,
    wsl: {
      ...selection.wsl,
      [getWslSelectionKey(normalizedTarget.wslDistro)]: accountId
    }
  }
}

export function removeCodexAccountIdFromSelection(
  selection: CodexManagedAccountRuntimeSelection,
  accountId: string
): CodexManagedAccountRuntimeSelection {
  const nextWsl: Record<string, string | null> = {}
  for (const [distro, selectedId] of Object.entries(selection.wsl)) {
    nextWsl[distro] = selectedId === accountId ? null : selectedId
  }
  return {
    host: selection.host === accountId ? null : selection.host,
    wsl: nextWsl
  }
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
  return {
    host: hostAccount && hostAccount.managedHomeRuntime !== 'wsl' ? selection.host : null,
    wsl: nextWsl
  }
}

export function getCodexSelectionTargetForAccount(
  account: CodexManagedAccount
): CodexAccountSelectionTarget {
  if (account.managedHomeRuntime === 'wsl') {
    return { runtime: 'wsl', wslDistro: account.wslDistro ?? null }
  }
  return { runtime: 'host' }
}

export function getWslManagedHomeIdentity(
  account: CodexManagedAccount | null
): { distro: string; linuxHomePath: string } | null {
  if (!account) {
    return null
  }
  const distro = account.wslDistro?.trim()
  const linuxHomePath = account.wslLinuxHomePath?.trim()
  if (account.managedHomeRuntime === 'wsl' && distro && linuxHomePath?.startsWith('/')) {
    return { distro, linuxHomePath }
  }
  const legacyHome = parseWslUncPath(account.managedHomePath)
  return legacyHome ? { distro: legacyHome.distro, linuxHomePath: legacyHome.linuxPath } : null
}
