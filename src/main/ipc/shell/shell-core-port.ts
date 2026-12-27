import { isAbsolute, resolve } from 'node:path'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  getRepoMainWorktreeId,
  repoCatalogCoversWorktree,
  splitWorktreeIdForFilesystem
} from '#shared/worktree/id'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { extractUncShareHost, normalizeUncHostKey } from '../../../shared/file-access/unc-host'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { OpenInApplication } from '../../../shared/ui-chrome/ui-chrome-types'
import type { ExternalTerminalMode } from '#shared/terminal/external-terminal-settings'
import {
  isDeviceNamespacePath,
  isNetworkSharePath
} from '../../filesystem/access/automatic-load-path-text'
import { getAllowedRoots } from '../../filesystem/access/filesystem-allowed-roots'
import { statWithoutArchiveLock } from '../../filesystem/asar-transparent-fs'
import { resolveRegisteredWorktreePath } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { resolvePlainTerminalWorkspace } from '../../workspaces/execution-host/local-project-runtime-resolution'
import {
  isWslMoveCwdFenced,
  isWslMoveWorkspaceBlocked
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  approveUncHostForSession,
  isApprovedUncHost
} from '../../filesystem/access/unc-host-approval'
import { usesWindowsPaths } from '../../filesystem/windows-entry-name'
import type { Store } from '../../persistence/loading-store/store'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

export type ShellCorePort = {
  getOpenInApplications(): readonly OpenInApplication[] | undefined
  getExternalTerminalMode?(): ExternalTerminalMode | undefined
  getExternalTerminalCommand?(): string | undefined
  resolveExternalTerminalDirectory?(workspaceId: string): Promise<string | null>
  permitNetworkPaths(paths: readonly string[]): Promise<readonly boolean[]>
  getSshTarget(connectionId: string): Promise<SshTarget | undefined> | SshTarget | undefined
  approveUncHost(hostKey: string, persist: boolean): Promise<boolean> | boolean
}

type ShellHandlerStore = Pick<Store, 'getSshTarget' | 'getSettings'> &
  Omit<RuntimeStore, 'getSettings'>

function localWorktreeDirectory(store: ShellHandlerStore, workspaceId: string): string | null {
  const parsed = splitWorktreeIdForFilesystem(workspaceId)
  if (!parsed) {
    return null
  }
  const repo = store.getRepoForHost(parsed.repoId, 'local')
  if (!repo || !isRepoOnCatalogHost(repo) || !repoCatalogCoversWorktree(repo, workspaceId)) {
    return null
  }
  const meta = store.peekWorktreeMetaForHost(workspaceId, 'local')
  if (
    meta?.isArchived ||
    (meta?.hostId && meta.hostId !== 'local') ||
    (!meta && workspaceId !== getRepoMainWorktreeId(repo))
  ) {
    return null
  }
  return meta?.taskFolderRoot || (isFolderRepo(repo) ? repo.path : parsed.worktreePath)
}

/** Store-backed shell core port for normal mode and the backend's `desktop:core` handlers. */
export function createStoreShellCorePort(store: ShellHandlerStore): ShellCorePort {
  return {
    getOpenInApplications: () => store.getSettings().openInApplications,
    getExternalTerminalMode: () => store.getSettings().externalTerminalMode,
    getExternalTerminalCommand: () => store.getSettings().externalTerminalCommand,
    async resolveExternalTerminalDirectory(workspaceId) {
      const folder = resolvePlainTerminalWorkspace(store, workspaceId)
      const directory = folder ? folder.path : localWorktreeDirectory(store, workspaceId)
      if (
        !directory ||
        folder?.folderWorkspace?.isArchived ||
        !isAbsolute(directory) ||
        isWslMoveWorkspaceBlocked(store, workspaceId) ||
        isWslMoveCwdFenced(directory) ||
        !(await isPermittedShellNetworkPath(directory, this))
      ) {
        return null
      }
      // A worktree ID embeds a path. Only open a root the local catalog actually registered.
      const path = folder ? directory : await resolveRegisteredWorktreePath(directory, store)
      return (await statWithoutArchiveLock(path)).isDirectory() ? path : null
    },
    permitNetworkPaths: async (paths) => {
      const allowedUncHosts = store.getSettings().allowedUncHosts
      let roots: readonly string[] | undefined
      const results: boolean[] = []
      for (const filePath of paths) {
        if (isDeviceNamespacePath(filePath)) {
          results.push(false)
          continue
        }
        if (!isNetworkSharePath(filePath)) {
          results.push(true)
          continue
        }
        const host = extractUncShareHost(filePath)
        if (host && isApprovedUncHost(host, allowedUncHosts)) {
          results.push(true)
          continue
        }
        roots ??= await getAllowedRoots(store)
        const resolvedTarget = resolve(filePath)
        results.push(roots.some((root) => isPathInsideOrEqual(root, resolvedTarget)))
      }
      return results
    },
    getSshTarget: (connectionId) => store.getSshTarget(connectionId),
    approveUncHost: (rawHost, persist) => {
      const hostKey = normalizeUncHostKey(rawHost)
      if (!hostKey) {
        return false
      }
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

/** External UNC stats trigger outbound SMB/NTLM on Windows; permit only approved hosts or allowed roots in one batch. */
export async function permitShellNetworkPaths(
  paths: readonly string[],
  core: Pick<ShellCorePort, 'permitNetworkPaths'>
): Promise<boolean[]> {
  const results = Array.from({ length: paths.length }, () => false)
  const networkIndices: number[] = []
  const networkPaths: string[] = []
  for (let index = 0; index < paths.length; index += 1) {
    const filePath = paths[index]!
    if (isDeviceNamespacePath(filePath)) {
      results[index] = false
    } else if (!isNetworkSharePath(filePath)) {
      results[index] = true
    } else {
      networkIndices.push(index)
      networkPaths.push(filePath)
    }
  }
  if (networkPaths.length > 0) {
    const allowed = await core.permitNetworkPaths(networkPaths)
    const valid = allowed.length === networkPaths.length
    for (let index = 0; index < networkIndices.length; index += 1) {
      results[networkIndices[index]!] = valid && allowed[index] === true
    }
  }
  return results
}

export async function isPermittedShellNetworkPath(
  filePath: string,
  core: Pick<ShellCorePort, 'permitNetworkPaths'>
): Promise<boolean> {
  return (await permitShellNetworkPaths([filePath], core))[0] === true
}
