import { join, posix as pathPosix, win32 as pathWin32 } from 'node:path'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import {
  parseWslUncPath,
  toLinuxPath,
  toWindowsWslUncPath
} from '../../../../shared/file-access/wsl-paths'
import { getDefaultWslDistro, getWslHome } from '../../../wsl/discovery/distro-catalog'
import { getCachedWslHome } from '../../../wsl/discovery/wsl-home-cache'
import { getWslManagedHomeIdentity } from './wsl-managed-accounts'

export function resolveWslDefaultTarget(
  target: CodexAccountSelectionTarget
): CodexAccountSelectionTarget {
  if (target.runtime !== 'wsl' || target.wslDistro?.trim()) {
    return target
  }
  const defaultDistro = getDefaultWslDistro()
  return defaultDistro ? { runtime: 'wsl', wslDistro: defaultDistro } : target
}

export function getWslSystemCodexHomePath(
  target: CodexAccountSelectionTarget,
  { probeHome = true }: { probeHome?: boolean } = {}
): string | null {
  if (process.platform !== 'win32') {
    return null
  }
  const distro = target.wslDistro?.trim() || getDefaultWslDistro()
  if (!distro) {
    return null
  }
  // Null (unknown home) means the guest's own ~/.codex, which is the system default anyway.
  const home = probeHome ? getWslHome(distro) : (getCachedWslHome(distro) ?? null)
  if (home && /^[A-Za-z]:[\\/]/.test(home)) {
    const linuxHome = toLinuxPath(home).trim()
    return linuxHome.startsWith('/')
      ? toWindowsWslUncPath(pathPosix.join(linuxHome, '.codex'), distro)
      : null
  }
  return home ? joinWslPath(home, '.codex') : null
}

/** Null when the account does not live in the target distro. */
export function getWslAccountCodexHomePath(
  account: CodexManagedAccount,
  targetDistro: string | undefined
): string | null {
  const wslHome = getWslManagedHomeIdentity(account)
  if (!wslHome) {
    return null
  }
  const accountDistro = wslHome.distro
  if (targetDistro && accountDistro.toLowerCase() !== targetDistro.toLowerCase()) {
    return null
  }
  if (/^[A-Za-z]:[\\/]/.test(account.managedHomePath)) {
    return toWindowsWslUncPath(wslHome.linuxHomePath, accountDistro)
  }
  return account.managedHomePath || toWindowsWslUncPath(wslHome.linuxHomePath, accountDistro)
}

function joinWslPath(basePath: string, ...segments: string[]): string {
  return parseWslUncPath(basePath)
    ? pathWin32.join(basePath, ...segments)
    : join(basePath, ...segments)
}
