import { isAbsolute, resolve } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  computeWorkspaceRoot,
  computeWorkspaceRootWithin,
  getWorktreePathSettings,
  workspaceRootMirrorsIntoWsl
} from '../../worktrees/paths/worktree-logic'
import { wslHomeUnlessStopped } from '../../../wsl/discovery/wsl-home-unless-stopped'
import { getWslDiscoveryRevision } from '../../../wsl/discovery/wsl-discovery-change'
import { getCachedWslHome } from '../../../wsl/discovery/wsl-home-cache'
import {
  getStoreAllowedRootsCache,
  readValidCachedAllowedRoots,
  storeCachedAllowedRoots
} from './allowed-roots-cache'
import { getWorktreeMirrorDistroForRuntime } from '../../../workspaces/execution-host/project-runtime-git-options'
import { resolveLocalProjectRuntimesForRepos } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import {
  buildProjectGroupChildIndex,
  collectProjectGroupSubtreeIds,
  type ProjectGroupChildIndex
} from '../../../../shared/project/groups/project-groups'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { hasRemoteFilesystemOwner } from './remote-filesystem-owner'
import { getLocalTaskFolderRoots } from './local-task-folder-roots'
import { isDeviceNamespacePath, isNetworkSharePath } from './automatic-load-path-text'
import { isWindowsReservedDeviceName } from '../../../filesystem/windows-entry-name'
import { extractUncShareHost } from '../../../../shared/file-access/unc-host'
import { getUncHostApprovalRevision, isApprovedUncHost } from './unc-host-approval'

type FolderScopeStore = Pick<RuntimeStore, 'getRepos'> &
  Partial<Pick<RuntimeStore, 'getProjectGroups' | 'getFolderWorkspaces'>>

function filterLocalRepos(repos: readonly Repo[]): Repo[] {
  return repos.filter((repo) => !hasRemoteFilesystemOwner(repo))
}

function isRemoteOnlyFolderScope(
  folderPath: string,
  projectGroupId: string,
  hasRemoteOwner: boolean,
  childGroupIndex: ProjectGroupChildIndex,
  repos: readonly Repo[]
): boolean {
  if (hasRemoteOwner) {
    return true
  }
  const groupIds = collectProjectGroupSubtreeIds(childGroupIndex, projectGroupId)
  let hasRemoteCandidate = false
  for (const repo of repos) {
    if (
      (typeof repo.projectGroupId === 'string' && groupIds.has(repo.projectGroupId)) ||
      isPathInsideOrEqual(folderPath, repo.path)
    ) {
      // One local candidate settles the scope without scanning the remaining repositories.
      if (!hasRemoteFilesystemOwner(repo)) {
        return false
      }
      hasRemoteCandidate = true
    }
  }
  return hasRemoteCandidate
}

/** Authorization rejects either remote ownership field, even where dispatch lets a workspace-local pin override legacy group ownership. */
function hasRemoteFolderWorkspaceOwner(
  workspace: FolderWorkspace,
  projectGroups: readonly ProjectGroup[]
): boolean {
  const group = projectGroups.find((group) => group.id === workspace.projectGroupId)
  return hasRemoteFilesystemOwner({
    connectionId: workspace.connectionId ?? group?.connectionId,
    executionHostId: workspace.executionHostId ?? group?.executionHostId
  })
}

function getLocalFolderScopeRoots(store: RuntimeStore, repos: readonly Repo[]): string[] {
  const scopeStore = store as FolderScopeStore
  // Narrow RuntimeStore doubles may omit additive folder-scope methods.
  const projectGroups = scopeStore.getProjectGroups?.() ?? []
  const childGroupIndex = buildProjectGroupChildIndex(projectGroups)
  const roots: string[] = []
  for (const group of projectGroups) {
    if (
      group.parentPath &&
      !isRemoteOnlyFolderScope(
        group.parentPath,
        group.id,
        hasRemoteFilesystemOwner(group),
        childGroupIndex,
        repos
      )
    ) {
      roots.push(resolve(group.parentPath))
    }
  }
  for (const workspace of scopeStore.getFolderWorkspaces?.() ?? []) {
    if (
      !isRemoteOnlyFolderScope(
        workspace.folderPath,
        workspace.projectGroupId,
        hasRemoteFolderWorkspaceOwner(workspace, projectGroups),
        childGroupIndex,
        repos
      )
    ) {
      roots.push(resolve(workspace.folderPath))
    }
  }
  return roots
}

/** The single path implementation that both judges and resolves a local root. */
type HostPathResolver = {
  isAbsolute: (value: string) => boolean
  resolve: (value: string) => string
}

/** Pair host-native absolute checks and resolution: cross-flavor acceptance could anchor C:\ws under POSIX cwd and grant an unrelated tree. */
export function resolveUnanchoredWorkspaceRoot(
  workspaceDir: string,
  hostPath: HostPathResolver = { isAbsolute, resolve }
): string | null {
  return hostPath.isAbsolute(workspaceDir) ? hostPath.resolve(workspaceDir) : null
}

// A broken distro must not hold every file check; the probe keeps running past this and caches.
const ALLOWED_ROOT_WSL_HOME_DEADLINE_MS = 5_000

function getLocalBotManagedFolderRoots(store: RuntimeStore): string[] {
  const roots: string[] = []
  const allowedUncHosts = store.getSettings().allowedUncHosts
  for (const bot of store.getBots?.() ?? []) {
    if (bot.hostId !== LOCAL_EXECUTION_HOST_ID || !bot.managedFolders?.length) {
      continue
    }
    for (const folderPath of bot.managedFolders) {
      if (
        !folderPath ||
        !isAbsolute(folderPath) ||
        isDeviceNamespacePath(folderPath) ||
        isWindowsReservedDeviceName(folderPath)
      ) {
        continue
      }
      const resolved = resolve(folderPath)
      if (isDeviceNamespacePath(resolved) || isWindowsReservedDeviceName(resolved)) {
        continue
      }
      if (isNetworkSharePath(resolved)) {
        const host = extractUncShareHost(resolved)
        if (!host || !isApprovedUncHost(host, allowedUncHosts)) {
          continue
        }
      }
      roots.push(resolved)
    }
  }
  return roots
}

/** Async because a root mirrored into WSL needs the distro's home, and a synchronous probe blocks main. */
export async function getAllowedRoots(store: RuntimeStore): Promise<readonly string[]> {
  const cache = getStoreAllowedRootsCache(store)
  const settings = store.getSettings()
  const platform = process.platform
  const cwd = process.cwd()
  const wslRevision = getWslDiscoveryRevision()
  const uncApprovalRevision = getUncHostApprovalRevision()
  const cachedRoots = readValidCachedAllowedRoots(
    cache,
    settings,
    platform,
    cwd,
    wslRevision,
    uncApprovalRevision
  )
  if (cachedRoots) {
    return cachedRoots
  }
  const startRevision = cache?.revision ?? 0

  // Rehydrate repos only once per authorization snapshot.
  const repos = store.getRepos()
  const localRepos = filterLocalRepos(repos)
  const localRepoIds = new Set(localRepos.map((repo) => repo.id))
  const localProjectMemberRoots = (store.getProjects?.() ?? []).flatMap((project) =>
    (project.members ?? [])
      .filter((member) => {
        if (!member.sourcePath || !isAbsolute(member.sourcePath)) {
          return false
        }
        if (member.repoId) {
          return (
            localRepoIds.has(member.repoId) &&
            (!member.sourceHostId || member.sourceHostId === LOCAL_EXECUTION_HOST_ID)
          )
        }
        return !member.sourceHostId || member.sourceHostId === LOCAL_EXECUTION_HOST_ID
      })
      .map((member) => resolve(member.sourcePath!))
  )
  const roots = [
    ...localRepos.map((repo) => resolve(repo.path)),
    ...getLocalFolderScopeRoots(store, repos),
    ...localProjectMemberRoots,
    ...getLocalTaskFolderRoots(store),
    ...getLocalBotManagedFolderRoots(store)
  ]
  let uncachedWslMirror = false
  let usedDeadlineFallback = false
  const mirroredWslHomes = new Map<string, string>()
  if (settings.workspaceDir) {
    if (localRepos.length === 0) {
      const unanchoredRoot = resolveUnanchoredWorkspaceRoot(settings.workspaceDir)
      if (unanchoredRoot) {
        roots.push(unanchoredRoot)
      }
    } else {
      const projectRuntimeByRepoId = resolveLocalProjectRuntimesForRepos(store, localRepos)
      const readWslHome = async (distro: string): Promise<string | null> => {
        const home = await wslHomeUnlessStopped(distro)
        if (home && getCachedWslHome(distro) === home) {
          mirroredWslHomes.set(distro, home)
        } else {
          uncachedWslMirror = true
        }
        return home
      }
      const workspaceRoots = await Promise.all(
        localRepos.map((repo) =>
          computeWorkspaceRootWithin(
            repo.path,
            // Match creation placement, including WSL, so newly created worktrees remain authorized.
            getWorktreePathSettings(
              repo,
              settings,
              getWorktreeMirrorDistroForRuntime(projectRuntimeByRepoId.get(repo.id))
            ),
            ALLOWED_ROOT_WSL_HOME_DEADLINE_MS,
            // An uncached home is only probed while its distro runs (E9).
            readWslHome,
            () => {
              usedDeadlineFallback = true
            }
          )
        )
      )
      roots.push(...workspaceRoots.map((root) => resolve(root)))
      // Creation places on Windows while the bridge is offline, which can latch mid-run.
      for (const repo of localRepos) {
        const plain = getWorktreePathSettings(repo, settings)
        if (
          getWorktreeMirrorDistroForRuntime(projectRuntimeByRepoId.get(repo.id)) &&
          !workspaceRootMirrorsIntoWsl(repo.path, plain)
        ) {
          roots.push(resolve(computeWorkspaceRoot(repo.path, plain)))
        }
      }
    }
  }
  const frozenRoots = Object.freeze(roots)
  if (!uncachedWslMirror && !usedDeadlineFallback) {
    storeCachedAllowedRoots(cache, store, {
      startRevision,
      settings,
      platform,
      cwd,
      wslRevision,
      uncApprovalRevision,
      wslHomes: mirroredWslHomes,
      roots: frozenRoots
    })
  }
  return frozenRoots
}
