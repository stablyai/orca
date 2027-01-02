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

function usageWorktreeRef(worktreeId: string, path: string, displayName: string): UsageWorktreeRef {
  return { worktreeId, path, displayName: displayName || basename(path) }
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

/** Worktrees by repo or folder workspace; a path belongs to whichever claimed it first. */
type KnownWorktrees = {
  byOwner: Map<string, UsageWorktreeRef[]>
  claimedPaths: Set<string>
}

/** Every local repo's own folder, and how to add its other worktrees. */
function startWithRepoFolders(localRepos: readonly Repo[]) {
  const reposById = new Map<string, Repo>()
  for (const repo of localRepos) {
    // Preserve the first match if corrupt state repeats a repo id.
    if (!reposById.has(repo.id)) {
      reposById.set(repo.id, repo)
    }
  }
  const byOwner = new Map<string, UsageWorktreeRef[]>()
  const seenPathsByRepo = new Map<string, Set<string>>()
  for (const repo of localRepos) {
    byOwner.set(repo.id, [
      usageWorktreeRef(getRepoMainWorktreeId(repo), repo.path, repo.displayName)
    ])
    seenPathsByRepo.set(repo.id, new Set([repo.path]))
  }
  const claimedPaths = new Set(localRepos.map((repo) => canonicalWorktreePath(repo.path)))

  const addWorktree = (worktreeId: string, displayName: string, remembered: boolean): void => {
    const parsed = splitWorktreeId(worktreeId)
    const repo = parsed && reposById.get(parsed.repoId)
    if (!repo) {
      return
    }
    const path = isFolderRepo(repo)
      ? (splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? parsed.worktreePath)
      : parsed.worktreePath
    const seenPaths = seenPathsByRepo.get(repo.id)
    const canonicalPath = canonicalWorktreePath(path)
    // Live rows claim paths first, so a reused path is never credited to a removed worktree.
    if (seenPaths?.has(path) || (remembered && claimedPaths.has(canonicalPath))) {
      return
    }
    seenPaths?.add(path)
    claimedPaths.add(canonicalPath)
    byOwner.get(repo.id)?.push(usageWorktreeRef(worktreeId, path, displayName))
  }
  return { byOwner, claimedPaths, addWorktree }
}

function addFolderWorkspaces(
  { byOwner, claimedPaths }: KnownWorktrees,
  store: Pick<UsageWorktreeSource, 'getFolderWorkspaces' | 'getProjectGroups'>
): void {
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
    if (!claimedPaths.has(canonicalPath) && !byOwner.has(folderKey)) {
      claimedPaths.add(canonicalPath)
      byOwner.set(folderKey, [usageWorktreeRef(folderKey, workspace.folderPath, workspace.name)])
    }
  }
}

/** Adds the folder a task ran in, when it ran on this computer. */
function taskFolderAdder({ byOwner, claimedPaths }: KnownWorktrees, repos: Repo[]) {
  const owners = createRepoRowExecutionHostLookup(repos)
  return (worktreeId: string, meta: UsageWorktreeMeta): void => {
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
      byOwner.get(repo.id)?.push(usageWorktreeRef(worktreeId, root, meta.displayName))
    }
  }
}

/** Live folders claim their paths before removed worktrees do, so a reused path counts for the live one. */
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
  const known = startWithRepoFolders(repos.filter((repo) => !getRepoRoutingConnectionId(repo)))

  // Background analytics must not spawn git scans that re-touch macOS protected folders.
  const liveMeta = store.getAllWorktreeMeta()
  const liveEntries = Object.entries(liveMeta)
  for (const [worktreeId, meta] of liveEntries) {
    known.addWorktree(worktreeId, meta.displayName, false)
  }
  addFolderWorkspaces(known, store)
  const addTaskFolder = taskFolderAdder(known, repos)
  for (const [worktreeId, meta] of liveEntries) {
    addTaskFolder(worktreeId, meta)
  }

  const names = store.getRememberedWorktreeDisplayNames()
  for (const [worktreeId, displayName] of names) {
    if (!Object.hasOwn(liveMeta, worktreeId)) {
      known.addWorktree(worktreeId, displayName, true)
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
  return known.byOwner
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
