import { dirname } from 'node:path'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  isFolderWorkspaceInstanceId,
  splitWorktreeId,
  worktreeIdsEqual
} from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../../git/worktrees/catalog/worktree-path-comparison'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { mayWorktreeWorkStartDistro } from '../../../git/worktrees/catalog/worktree-list-from-records'
import { localWorktreePathPresence } from '../../../workspaces/catalog/local-worktree-path-presence'
import { listRegisteredWorktreeGraph } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import { presence } from '../../../workspaces/cleanup/chat-history/folder-presence'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { worktreesNotProvenRemoved } from '../../../workspaces/removal/unlisted-worktree-proof'
import {
  resolveWorktreeRemovalRepoOwner,
  type WorktreeRemovalRepoSource
} from '../../../workspaces/removal/worktree-removal-repo-owner'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'

const PROOF_TIMEOUT_MS = 10_000

type KnownWorktrees = Record<string, Pick<WorktreeMeta, 'hostId' | 'priorWorktreeIds'>>

type RemovedWorktreeStore = WorktreeRemovalRepoSource &
  ProjectRuntimeResolutionStore & {
    getAllWorktreeMeta: () => KnownWorktrees
    getAllWorktreeMetaForHost?: (hostId: ExecutionHostId, repoId?: string) => KnownWorktrees
  }

/**
 * Whether a Git worktree on this machine was deleted. Its folder must be missing, Orca must hold no
 * row for it (a renamed or archived one keeps its row), and its repo must no longer register it (an
 * unmounted drive's checkouts stay registered). Anything unreadable is false.
 */
export async function isLocalWorktreeProvenRemoved(
  store: RemovedWorktreeStore,
  worktreeId: string
): Promise<boolean> {
  const proof = await withTimeoutResult(proveRemoved(store, worktreeId), PROOF_TIMEOUT_MS)
  return proof.ok && proof.value
}

/** An unforced delete may finish though the scan already dropped the row; a missing parent folder may be an unplugged drive. */
export async function canFinishDeleteWithoutRow(
  store: RemovedWorktreeStore,
  worktreeId: string,
  hostId: ExecutionHostId,
  registeredWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): Promise<boolean> {
  const parsed = splitWorktreeId(worktreeId)
  return (
    parsed !== null &&
    hostId === LOCAL_EXECUTION_HOST_ID &&
    !registeredWorktrees.some(({ path }) => isWorktreePathDescendant(path, parsed.worktreePath)) &&
    (await isLocalWorktreeProvenRemoved(store, worktreeId)) &&
    (await localWorktreePathPresence(dirname(parsed.worktreePath))) === 'directory'
  )
}

async function proveRemoved(store: RemovedWorktreeStore, worktreeId: string): Promise<boolean> {
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed || isFolderWorkspaceInstanceId(worktreeId)) {
    return false
  }
  const { repoId, worktreePath } = parsed
  const owner = resolveWorktreeRemovalRepoOwner(store, repoId, LOCAL_EXECUTION_HOST_ID)
  if (
    owner.kind !== 'resolved' ||
    isFolderRepo(owner.repo) ||
    isWslBackedPath(owner.repo.path) ||
    orcaStillListsWorktree(store, repoId, worktreeId) ||
    (await presence(worktreePath)) !== 'missing'
  ) {
    return false
  }
  const gitOptions = getLocalProjectWorktreeGitOptions(store, owner.repo)
  if (gitOptions.wslDistro || (await mayWorktreeWorkStartDistro(owner.repo.path))) {
    return false
  }
  const registered = await listRegisteredWorktreeGraph(
    owner.repo.path,
    { timeout: PROOF_TIMEOUT_MS },
    true
  )
  return (
    registered.length > 0 &&
    !registered.some((worktree) => areWorktreePathsEqual(worktree.path, worktreePath)) &&
    // On Windows a registration written by the other Git names the path in another spelling.
    (await worktreesNotProvenRemoved(owner.repo, [worktreeId])).length === 0
  )
}

/** Whether a local row names this worktree, by its current ID or one it had before a rename. */
export function orcaStillListsWorktree(
  store: RemovedWorktreeStore,
  repoId: string,
  worktreeId: string
): boolean {
  return Object.entries(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID, repoId)).some(
    ([id, meta]) =>
      [id, ...(meta.priorWorktreeIds ?? [])].some((known) => worktreeIdsEqual(known, worktreeId))
  )
}
