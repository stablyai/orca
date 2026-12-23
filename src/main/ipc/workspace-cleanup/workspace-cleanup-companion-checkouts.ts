import path from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import type { Worktree } from '../../../shared/worktree/types'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath
} from '../../git/worktrees/catalog/worktree-path-comparison'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { WorkspaceCleanupScanCancelledError } from './workspace-cleanup-scan-primitives'

type CompanionOwner = { repoId: string; path: string }

/** The other repos' checkouts in a multi-repo workspace; deleting the workspace removes them too. */
export function listCompanionCheckouts(
  workspace: Pick<Worktree, 'path' | 'taskFolderMembers'>
): { member: TaskFolderMemberCheckout; pathKeys: ReadonlySet<string> }[] {
  const members = workspace.taskFolderMembers ?? []
  const isAnchor = (member: TaskFolderMemberCheckout): boolean =>
    areWorktreePathsEqual(member.checkoutPath, workspace.path)
  const anchor = members.find(isAnchor)
  return members
    .filter((member) => member.kind === 'git' && !isAnchor(member))
    .map((member) => {
      const paths = [member.checkoutPath]
      if (anchor) {
        // Git lists real paths, so under a linked workspace root only the anchor locates its siblings.
        paths.push(
          path.resolve(workspace.path, path.relative(anchor.relativePath, member.relativePath))
        )
      }
      return { member, pathKeys: new Set(paths.map((entry) => canonicalWorktreePath(entry))) }
    })
}

/** Leaves out checkouts that a still listed workspace holds as companions; one filter serves one scan. */
export function createCompanionCheckoutFilter(
  store: RuntimeStore,
  checkoutsByPath: (repo: Repo) => Promise<ReadonlyMap<string, unknown>>
): <T extends { path: string }>(checkouts: readonly T[]) => Promise<T[]> {
  let ownersByPath: ReturnType<typeof readCompanionOwners> | undefined
  // Null when the repo cannot be checked: its workspaces keep their companions out of reach.
  const listPaths = async (repoId: string): Promise<ReadonlyMap<string, unknown> | null> => {
    const repo = store.getRepoForHost?.(repoId, LOCAL_EXECUTION_HOST_ID)
    if (!repo) {
      return new Map()
    }
    if (isFolderRepo(repo)) {
      return null
    }
    try {
      return await checkoutsByPath(repo)
    } catch (error) {
      if (error instanceof WorkspaceCleanupScanCancelledError) {
        throw error
      }
      return null
    }
  }
  const listedPathsByRepo = new Map<string, ReturnType<typeof listPaths>>()
  const isListed = async (owner: CompanionOwner): Promise<boolean> => {
    let listing = listedPathsByRepo.get(owner.repoId)
    if (!listing) {
      listing = listPaths(owner.repoId)
      listedPathsByRepo.set(owner.repoId, listing)
    }
    const listed = await listing
    return listed === null || listed.has(canonicalWorktreePath(owner.path))
  }
  return async <T extends { path: string }>(checkouts: readonly T[]) => {
    ownersByPath ??= readCompanionOwners(store)
    const kept: T[] = []
    for (const checkout of checkouts) {
      const owners = ownersByPath.get(canonicalWorktreePath(checkout.path)) ?? []
      if (!(await Promise.all(owners.map(isListed))).includes(true)) {
        kept.push(checkout)
      }
    }
    return kept
  }
}

function readCompanionOwners(store: RuntimeStore): Map<string, CompanionOwner[]> {
  const ownersByPath = new Map<string, CompanionOwner[]>()
  const allMeta = readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID)
  for (const [worktreeId, { taskFolderMembers }] of Object.entries(allMeta)) {
    const parsed = taskFolderMembers && splitWorktreeIdForFilesystem(worktreeId)
    if (!parsed) {
      continue
    }
    const owner = { repoId: parsed.repoId, path: parsed.worktreePath }
    for (const { pathKeys } of listCompanionCheckouts({ path: owner.path, taskFolderMembers })) {
      for (const key of pathKeys) {
        ownersByPath.set(key, [...(ownersByPath.get(key) ?? []), owner])
      }
    }
  }
  return ownersByPath
}
