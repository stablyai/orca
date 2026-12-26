import { resolve } from 'node:path'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { extractUncShareHost, normalizeUncHostKey } from '../../../shared/file-access/unc-host'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { OpenInApplication } from '../../../shared/ui-chrome/ui-chrome-types'
import {
  isDeviceNamespacePath,
  isNetworkSharePath
} from '../../filesystem/access/automatic-load-path-text'
import { getAllowedRoots } from '../../filesystem/access/filesystem-allowed-roots'
import {
  approveUncHostForSession,
  isApprovedUncHost
} from '../../filesystem/access/unc-host-approval'
import { usesWindowsPaths } from '../../filesystem/windows-entry-name'
import type { Store } from '../../persistence/loading-store/store'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

export type ShellAllowedRootsSnapshot = {
  readonly roots: readonly string[]
  readonly allowedUncHosts?: readonly string[]
}

export type ShellCorePort = {
  getOpenInApplications(): readonly OpenInApplication[] | undefined
  getAllowedUncHosts(): readonly string[] | undefined
  getAllowedRoots(): Promise<ShellAllowedRootsSnapshot>
  getSshTarget(connectionId: string): Promise<SshTarget | undefined> | SshTarget | undefined
  approveUncHost(hostKey: string, persist: boolean): Promise<boolean> | boolean
}

type ShellHandlerStore = Pick<Store, 'getSshTarget' | 'getSettings'> &
  Omit<RuntimeStore, 'getSettings'>

/** Store-backed shell core port for normal mode. */
export function createStoreShellCorePort(store: ShellHandlerStore): ShellCorePort {
  return {
    getOpenInApplications: () => store.getSettings().openInApplications,
    getAllowedUncHosts: () => store.getSettings().allowedUncHosts,
    getAllowedRoots: async () => ({ roots: await getAllowedRoots(store) }),
    getSshTarget: (connectionId) => store.getSshTarget(connectionId),
    approveUncHost: (hostKey, persist) => {
      approveUncHostForSession(hostKey)
      if (persist) {
        const existing = store.getSettings().allowedUncHosts ?? []
        if (!existing.some((entry) => normalizeUncHostKey(entry) === hostKey)) {
          store.updateSettings?.(
            { allowedUncHosts: [...existing, hostKey] },
            { notifyListeners: true }
          )
        }
      }
      return true
    }
  }
}

/** Forwards session UNC host approval for Windows file-picker selections to the active core owner. */
export async function approvePickedUncPaths(
  paths: readonly string[],
  core: Pick<ShellCorePort, 'approveUncHost'>
): Promise<void> {
  if (!usesWindowsPaths()) {
    return
  }
  for (const filePath of paths) {
    const host = extractUncShareHost(filePath)
    const hostKey = host ? normalizeUncHostKey(host) : ''
    if (hostKey) {
      await core.approveUncHost(hostKey, false)
    }
  }
}

/** External UNC stats trigger outbound SMB/NTLM on Windows; permit only approved hosts or allowed roots. */
export async function isPermittedShellNetworkPath(
  filePath: string,
  core?: Pick<ShellCorePort, 'getAllowedUncHosts' | 'getAllowedRoots'>
): Promise<boolean> {
  if (isDeviceNamespacePath(filePath)) {
    return false
  }
  if (!isNetworkSharePath(filePath)) {
    return true
  }
  if (!core) {
    return false
  }
  const host = extractUncShareHost(filePath)
  if (host && isApprovedUncHost(host, core.getAllowedUncHosts())) {
    return true
  }
  try {
    const { roots, allowedUncHosts } = await core.getAllowedRoots()
    if (host && allowedUncHosts && isApprovedUncHost(host, allowedUncHosts)) {
      return true
    }
    const resolvedTarget = resolve(filePath)
    return roots.some((root) => isPathInsideOrEqual(root, resolvedTarget))
  } catch {
    return false
  }
}
