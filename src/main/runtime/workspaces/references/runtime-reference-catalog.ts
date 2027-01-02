import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  ReferenceWorkspace,
  RuntimeReferenceListResult
} from '../../../../shared/workspace-attachments/runtime-reference-contracts'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { mergeWorktree } from '../../../workspaces/catalog/worktree-metadata-merge'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import {
  type ExecutionHostId,
  getRepoExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  isFolderWorkspaceInstanceId,
  splitWorktreeIdForFilesystem,
  worktreeIdsEqual
} from '../../../../shared/worktree/id'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceToWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  getWorkspaceAttachments,
  matchesLegacyWorkspaceAttachment
} from '../../../../shared/workspace-attachments/workspace-attachments'
import { legacyWorkspaceAttachments } from '../../../../shared/workspace-attachments/workspace-attachment-legacy'
import { getWorkspaceReferenceIdentity } from '../../../../shared/workspace-attachments/workspace-reference-identity'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import {
  isWslUncPathForCallerLinuxPath,
  isWslUncPathForLinuxMountedPath
} from '../../../../shared/file-access/wsl-path-aliases'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { branchSelectorMatches, runtimePathsEqual } from '../catalog/runtime-worktree-path-identity'
import { storedNameMatcher } from '../../../../shared/text/typed-name-normalization'
import {
  WORKSPACE_SELECTOR_NOT_FOUND,
  isWorkspaceSelectorNotFound
} from '../catalog/workspace-selector-candidates'

type ReferenceWorkspaceStore = Pick<
  RuntimeStore,
  | 'getRepos'
  | 'getAllWorktreeMeta'
  | 'getAllWorktreeMetaForHost'
  | 'getProjectGroups'
  | 'getFolderWorkspaces'
>
type ReposByIdentity = ReadonlyMap<string, Repo>

/** Worktrees with saved metadata first, then those only the cached scan knows, then folder workspaces. */
export function listReferenceWorkspaces(
  store: ReferenceWorkspaceStore,
  cached: readonly Worktree[] = []
): ReferenceWorkspace[] {
  const repos = store.getRepos()
  const ownerCounts = new Map<string, number>()
  for (const repo of repos) {
    ownerCounts.set(repo.id, (ownerCounts.get(repo.id) ?? 0) + 1)
  }
  const metadataByHost = new Map(
    [...new Set(repos.map(getRepoExecutionHostId))].map((host) => [
      host,
      readAllWorktreeMetaForHost(store, host)
    ])
  )
  const cachedByIdentity = new Map(cached.map((row) => [getWorktreeHostIdentity(row), row]))
  const reposByIdentity = new Map(
    repos.map((repo) => [
      getWorktreeHostIdentity({
        id: repo.id,
        hostId: getRepoExecutionHostId(repo)
      }),
      repo
    ])
  )
  const rows: ReferenceWorkspace[] = []
  addSavedWorktrees(rows, { metadataByHost, ownerCounts, cachedByIdentity, reposByIdentity })
  addUnsavedWorktrees(rows, cached, reposByIdentity)
  addFolderWorkspaces(rows, store)
  return rows
}

function addSavedWorktrees(
  rows: ReferenceWorkspace[],
  {
    metadataByHost,
    ownerCounts,
    cachedByIdentity,
    reposByIdentity
  }: {
    metadataByHost: ReadonlyMap<ExecutionHostId, Readonly<Record<string, WorktreeMeta>>>
    ownerCounts: ReadonlyMap<string, number>
    cachedByIdentity: ReadonlyMap<string, Worktree>
    reposByIdentity: ReposByIdentity
  }
): void {
  for (const [hostId, metadata] of metadataByHost) {
    for (const [id, meta] of Object.entries(metadata)) {
      const parsed = splitWorktreeIdForFilesystem(id)
      if (!parsed) {
        continue
      }
      const repo = reposByIdentity.get(getWorktreeHostIdentity({ id: parsed.repoId, hostId }))
      if (!repo) {
        continue
      }
      // Metadata without a host cannot say which of several hosts' repos it belongs to.
      if (!meta.hostId && (ownerCounts.get(repo.id) ?? 0) > 1) {
        continue
      }
      const scanned = cachedByIdentity.get(getWorktreeHostIdentity({ id, hostId }))
      const worktree = mergeWorktree(
        repo.id,
        {
          path: parsed.worktreePath,
          head: scanned?.head ?? '',
          branch: scanned?.branch ?? '',
          isBare: scanned?.isBare ?? false,
          isMainWorktree: runtimePathsEqual(parsed.worktreePath, repo.path)
        },
        { ...meta, hostId },
        repo.displayName
      )
      rows.push({
        ...worktree,
        id,
        path: (isFolderRepo(repo) && meta.taskFolderRoot) || parsed.worktreePath,
        kind: 'worktree',
        name: worktree.displayName,
        repo: repo.displayName,
        linkedItems: getWorkspaceAttachments(worktree)
      })
    }
  }
}

function addUnsavedWorktrees(
  rows: ReferenceWorkspace[],
  cached: readonly Worktree[],
  reposByIdentity: ReposByIdentity
): void {
  const saved = new Set(rows.map(getWorktreeHostIdentity))
  for (const worktree of cached) {
    const repo = reposByIdentity.get(
      getWorktreeHostIdentity({ id: worktree.repoId, hostId: worktree.hostId })
    )
    if (!repo || saved.has(getWorktreeHostIdentity(worktree))) {
      continue
    }
    rows.push({
      ...worktree,
      kind: 'worktree',
      name: worktree.displayName,
      repo: repo.displayName,
      linkedItems: getWorkspaceAttachments(worktree)
    })
  }
}

function addFolderWorkspaces(
  rows: ReferenceWorkspace[],
  store: Pick<ReferenceWorkspaceStore, 'getProjectGroups' | 'getFolderWorkspaces'>
): void {
  const groups = new Map(store.getProjectGroups().map((group) => [group.id, group]))
  for (const folder of store.getFolderWorkspaces()) {
    const worktree = folderWorkspaceToWorktree(folder)
    rows.push({
      ...worktree,
      kind: 'folder',
      name: folder.name,
      repo: groups.get(folder.projectGroupId)?.name ?? folder.projectGroupId,
      linkedItems: getWorkspaceAttachments(worktree)
    })
  }
}

export function listWorkspaceReferences(worktree: ReferenceWorkspace): RuntimeReferenceListResult {
  const selected = legacyWorkspaceAttachments(worktree)
  return {
    worktree,
    references: getWorkspaceAttachments(worktree).map((item) => ({
      ...item,
      key: getWorkspaceReferenceIdentity(item),
      selected: selected.some((legacy) => matchesLegacyWorkspaceAttachment(item, legacy))
    }))
  }
}

type ReferenceWorktreeListing = {
  cached: () => readonly Worktree[] | undefined
  scan: () => Promise<readonly Worktree[]>
}

/** Rows need the real branch and head, so a cold cache is filled by a scan first. */
export async function listWarmedReferenceWorkspaces(
  store: ReferenceWorkspaceStore,
  listing: ReferenceWorktreeListing
): Promise<ReferenceWorkspace[]> {
  return listReferenceWorkspaces(store, listing.cached() ?? (await listing.scan()))
}

/** Selects from the cached listing, else from one scan; a cache miss rescans once because unsaved
 *  worktrees only resolve after one. */
export async function selectWarmedReferenceWorkspace(
  store: ReferenceWorkspaceStore,
  listing: ReferenceWorktreeListing,
  selector: string,
  cwd?: string,
  requiredHostId?: ExecutionHostId
): Promise<ReferenceWorkspace> {
  const rowsOf = (worktrees: readonly Worktree[]) =>
    listReferenceWorkspaces(store, worktrees).filter(
      (row) => requiredHostId === undefined || row.hostId === requiredHostId
    )
  const cached = listing.cached()
  try {
    return selectReferenceWorkspace(rowsOf(cached ?? (await listing.scan())), selector, cwd)
  } catch (error) {
    if (!cached || !isWorkspaceSelectorNotFound(error)) {
      throw error
    }
    return selectReferenceWorkspace(rowsOf(await listing.scan()), selector, cwd)
  }
}

function referenceWorkspacePaths(row: ReferenceWorkspace): string[] {
  const taskFolderRoot = row.taskFolderRoot?.trim()
  return taskFolderRoot && !runtimePathsEqual(taskFolderRoot, row.path)
    ? [row.path, taskFolderRoot]
    : [row.path]
}

function selectReferenceWorkspace(
  workspaces: readonly ReferenceWorkspace[],
  selector: string,
  cwd?: string
): ReferenceWorkspace {
  let matches: ReferenceWorkspace[]
  if (selector === 'current') {
    if (!cwd) {
      throw new Error('Current workspace requires a local working directory')
    }
    const scored = workspaces.flatMap((row) => {
      if (row.hostId !== 'local') {
        return []
      }
      const depths = referenceWorkspacePaths(row)
        .filter((candidate) => isPathInsideOrEqual(candidate, cwd))
        .map((candidate) => normalizeRuntimePathForComparison(candidate).length)
      return depths.length ? [{ row, depth: Math.max(...depths) }] : []
    })
    const longest = Math.max(-1, ...scored.map((entry) => entry.depth))
    matches = scored.filter((entry) => entry.depth === longest).map((entry) => entry.row)
  } else if (selector.startsWith('identity:')) {
    matches = workspaces.filter((row) => row.identity?.key === selector.slice(9))
  } else if (selector.startsWith('id:')) {
    matches = workspaces.filter((row) => worktreeIdsEqual(row.id, selector.slice(3)))
  } else if (selector.startsWith('name:')) {
    const matchesName = storedNameMatcher(selector.slice(5))
    matches = workspaces.filter((row) => matchesName(row.name))
  } else if (selector.startsWith('path:')) {
    const path = selector.slice(5)
    const distro = cwd ? parseWslUncPath(cwd)?.distro : undefined
    const linuxPath = path.startsWith('/') && !path.startsWith('//') && !path.includes('\\')
    matches = workspaces.filter((row) =>
      referenceWorkspacePaths(row).some(
        (rowPath) =>
          runtimePathsEqual(rowPath, path) ||
          Boolean(
            cwd &&
            linuxPath &&
            row.hostId === 'local' &&
            (isWslUncPathForLinuxMountedPath(rowPath, path) ||
              (distro && isWslUncPathForCallerLinuxPath(rowPath, path, distro)))
          )
      )
    )
  } else if (selector.startsWith('branch:')) {
    matches = workspaces.filter(
      (row) => row.branch && branchSelectorMatches(row.branch, selector.slice(7))
    )
  } else if (selector.startsWith('issue:')) {
    matches = workspaces.filter(
      (row) => typeof row.linkedIssue === 'number' && String(row.linkedIssue) === selector.slice(6)
    )
  } else {
    matches = workspaces.filter(
      (row) =>
        row.id === selector ||
        referenceWorkspacePaths(row).some((rowPath) => runtimePathsEqual(rowPath, selector)) ||
        (row.branch && branchSelectorMatches(row.branch, selector))
    )
  }
  // Deduplicate same-host duplicate registrations of one checkout; distinct checkouts, different
  // hosts, and folder workspaces sharing one path remain distinct.
  if (
    (selector === 'current' || selector.startsWith('path:')) &&
    matches.length > 1 &&
    !matches.some((row) => row.kind === 'folder' || isFolderWorkspaceInstanceId(row.id)) &&
    new Set(matches.map((row) => row.hostId)).size === 1 &&
    new Set(matches.map((row) => normalizeRuntimePathForComparison(row.path))).size === 1
  ) {
    return matches[0]
  }
  if (matches.length !== 1) {
    throw new Error(matches.length ? 'selector_ambiguous' : WORKSPACE_SELECTOR_NOT_FOUND)
  }
  return matches[0]
}
