import { basename } from 'node:path'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '#shared/repository/repo-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  getRepoMainWorktreeId,
  splitWorktreeId,
  splitWorktreeIdForFilesystem
} from '#shared/worktree/id'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import {
  getRepoRoutingConnectionId,
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '#shared/execution-host/worktree-execution-host-resolution'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { UsageWorktreeCatalog } from '../usage-store-host'

export type UsageWorktreeRef = {
  worktreeId: string
  path: string
  displayName: string
}

function getDefaultUsageWorktreeLabel(pathValue: string): string {
  return basename(pathValue)
}

export type UsageFolderWorkspaceRef = Pick<
  FolderWorkspace,
  'id' | 'name' | 'folderPath' | 'connectionId' | 'executionHostId' | 'projectGroupId'
>

export type UsageProjectGroupHostRef = {
  id: string
  connectionId?: string | null
  executionHostId?: string | null
}

export type UsageWorktreeMeta = Pick<WorktreeMeta, 'displayName' | 'taskFolderRoot' | 'hostId'>

export type UsageWorktreeSource = {
  getRepos: () => Repo[]
  getFolderWorkspaces?: () => UsageFolderWorkspaceRef[]
  getProjectGroups?: () => UsageProjectGroupHostRef[]
  getAllWorktreeMeta: () => Record<string, UsageWorktreeMeta>
  /** Worktrees seen before, removed ones included, keyed by id with their display names. */
  getRememberedWorktreeDisplayNames: () => ReadonlyMap<string, string>
  getRememberedTaskFolderRoots?: () => ReadonlyMap<string, string>
  /** Resolves once remembered worktrees are read; attribution before that would drop removed ones. */
  whenLoaded: () => Promise<void>
}

export function loadKnownUsageWorktreesByRepo(
  store: Pick<
    UsageWorktreeSource,
    | 'getAllWorktreeMeta'
    | 'getRememberedWorktreeDisplayNames'
    | 'getRememberedTaskFolderRoots'
    | 'getFolderWorkspaces'
    | 'getProjectGroups'
  >,
  repos: Repo[]
): Map<string, UsageWorktreeRef[]> {
  const localRepos = repos.filter((repo) => !getRepoRoutingConnectionId(repo))
  const localReposById = new Map<string, Repo>()
  for (const repo of localRepos) {
    const repoId = repo.id
    // Preserve the first match if corrupt state repeats a repo id.
    if (!localReposById.has(repoId)) {
      localReposById.set(repoId, repo)
    }
  }
  const worktreesByRepo = new Map<string, UsageWorktreeRef[]>()
  const seenPathsByRepo = new Map<string, Set<string>>()

  for (const repo of localRepos) {
    worktreesByRepo.set(repo.id, [
      {
        worktreeId: getRepoMainWorktreeId(repo),
        path: repo.path,
        displayName: repo.displayName || getDefaultUsageWorktreeLabel(repo.path)
      }
    ])
    seenPathsByRepo.set(repo.id, new Set([repo.path]))
  }

  const claimedPaths = new Set(localRepos.map((repo) => canonicalWorktreePath(repo.path)))
  const addWorktree = (worktreeId: string, displayName: string, remembered: boolean): void => {
    const parsed = splitWorktreeId(worktreeId)
    if (!parsed) {
      return
    }
    const repo = localReposById.get(parsed.repoId)
    if (!repo) {
      return
    }
    const worktreePath = isFolderRepo(repo)
      ? (splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? parsed.worktreePath)
      : parsed.worktreePath
    const seenPaths = seenPathsByRepo.get(parsed.repoId)
    const canonicalPath = canonicalWorktreePath(worktreePath)
    // Live rows claim paths first, so a reused path is never credited to a removed worktree.
    if (seenPaths?.has(worktreePath) || (remembered && claimedPaths.has(canonicalPath))) {
      return
    }
    seenPaths?.add(worktreePath)
    claimedPaths.add(canonicalPath)
    worktreesByRepo.get(parsed.repoId)?.push({
      worktreeId,
      path: worktreePath,
      displayName: displayName || getDefaultUsageWorktreeLabel(worktreePath)
    })
  }

  // Background analytics must not spawn git scans that re-touch macOS protected folders.
  const liveMeta = store.getAllWorktreeMeta()
  const liveEntries = Object.entries(liveMeta)
  for (const [worktreeId, meta] of liveEntries) {
    addWorktree(worktreeId, meta.displayName, false)
  }

  // Live folder workspaces claim paths ahead of removed worktrees so reused paths attribute live.
  const projectGroupsById = new Map(
    (store.getProjectGroups?.() ?? []).map((group) => [group.id, group])
  )
  for (const workspace of store.getFolderWorkspaces?.() ?? []) {
    const group = workspace.projectGroupId
      ? projectGroupsById.get(workspace.projectGroupId)
      : undefined
    if (
      !workspace.folderPath ||
      !isRepoOnCatalogHost(workspace) ||
      (group && !isRepoOnCatalogHost(group))
    ) {
      continue
    }
    const folderKey = folderWorkspaceKey(workspace.id)
    const canonicalPath = canonicalWorktreePath(workspace.folderPath)
    if (claimedPaths.has(canonicalPath) || worktreesByRepo.has(folderKey)) {
      continue
    }
    claimedPaths.add(canonicalPath)
    worktreesByRepo.set(folderKey, [
      {
        worktreeId: folderKey,
        path: workspace.folderPath,
        displayName: workspace.name || getDefaultUsageWorktreeLabel(workspace.folderPath)
      }
    ])
  }

  const owners = createRepoRowExecutionHostLookup(repos)
  const addTaskFolder = (worktreeId: string, meta: UsageWorktreeMeta): void => {
    const root = meta.taskFolderRoot?.trim()
    if (!root) {
      return
    }
    const repoId = splitWorktreeId(worktreeId)?.repoId
    const repo = repoId && owners.byHost(repoId, LOCAL_EXECUTION_HOST_ID)
    if (
      !repo ||
      !isRepoOnCatalogHost(repo) ||
      (meta.hostId ? meta.hostId !== LOCAL_EXECUTION_HOST_ID : owners.rowsFor(repo.id).length !== 1)
    ) {
      return
    }
    const canonicalPath = canonicalWorktreePath(root)
    if (!claimedPaths.has(canonicalPath)) {
      claimedPaths.add(canonicalPath)
      worktreesByRepo.get(repo.id)?.push({
        worktreeId,
        path: root,
        displayName: meta.displayName || getDefaultUsageWorktreeLabel(root)
      })
    }
  }
  for (const [worktreeId, meta] of liveEntries) {
    addTaskFolder(worktreeId, meta)
  }

  const names = store.getRememberedWorktreeDisplayNames()
  for (const [worktreeId, displayName] of names) {
    if (!Object.hasOwn(liveMeta, worktreeId)) {
      addWorktree(worktreeId, displayName, true)
    }
  }
  // Live paths and actual checkout paths take precedence over former Task Folder roots.
  for (const [worktreeId, root] of store.getRememberedTaskFolderRoots?.() ?? []) {
    const displayName = names.get(worktreeId)
    if (displayName !== undefined && !Object.hasOwn(liveMeta, worktreeId)) {
      addTaskFolder(worktreeId, {
        displayName,
        taskFolderRoot: root,
        hostId: LOCAL_EXECUTION_HOST_ID
      })
    }
  }

  return worktreesByRepo
}

/** The repo/worktree catalog a usage service attributes sessions against, read from its host's store. */
export async function readUsageWorktreeCatalog(
  source: UsageWorktreeSource
): Promise<UsageWorktreeCatalog> {
  await source.whenLoaded()
  const repos = source.getRepos()
  const worktreesByRepo = loadKnownUsageWorktreesByRepo(source, repos)
  return {
    repoIds: [...new Set([...repos.map((repo) => repo.id), ...worktreesByRepo.keys()])],
    worktreesByRepo: [...worktreesByRepo]
  }
}
