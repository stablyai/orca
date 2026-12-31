import { dirname } from 'node:path'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  isFolderWorkspaceInstanceId,
  splitWorktreeId,
  worktreeIdentityKey
} from '#shared/worktree/id'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import {
  canonicalWorktreePath,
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
const PRESENCE_CONCURRENCY = 8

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
  const repoId = splitWorktreeId(worktreeId)?.repoId
  return (
    repoId !== undefined &&
    (await localWorktreesProvenRemoved(store, repoId, [worktreeId])).length === 1
  )
}

/** The same for several worktrees of one repo, with one Git listing. */
export async function localWorktreesProvenRemoved(
  store: RemovedWorktreeStore,
  repoId: string,
  worktreeIds: readonly string[]
): Promise<string[]> {
  const proof = await withTimeoutResult(proveRemoved(store, repoId, worktreeIds), PROOF_TIMEOUT_MS)
  return proof.ok ? proof.value : []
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

async function proveRemoved(
  store: RemovedWorktreeStore,
  repoId: string,
  worktreeIds: readonly string[]
): Promise<string[]> {
  const owner = resolveWorktreeRemovalRepoOwner(store, repoId, LOCAL_EXECUTION_HOST_ID)
  if (owner.kind !== 'resolved' || isFolderRepo(owner.repo) || isWslBackedPath(owner.repo.path)) {
    return []
  }
  const listed = worktreeKeysOrcaLists(store, repoId)
  const candidates = worktreeIds.flatMap((id) => {
    const parsed = splitWorktreeId(id)
    return parsed?.repoId === repoId &&
      !isFolderWorkspaceInstanceId(id) &&
      !listed.has(worktreeIdentityKey(id))
      ? [{ id, path: parsed.worktreePath }]
      : []
  })
  const presences = await mapWithConcurrency(candidates, PRESENCE_CONCURRENCY, ({ path }) =>
    presence(path)
  )
  const missing = candidates.filter((_, index) => presences[index] === 'missing')
  if (missing.length === 0) {
    return []
  }
  const gitOptions = getLocalProjectWorktreeGitOptions(store, owner.repo)
  if (gitOptions.wslDistro || (await mayWorktreeWorkStartDistro(owner.repo.path))) {
    return []
  }
  const registered = await listRegisteredWorktreeGraph(
    owner.repo.path,
    { timeout: PROOF_TIMEOUT_MS },
    true
  )
  if (registered.length === 0) {
    return []
  }
  const registeredPaths = new Set(registered.map(({ path }) => canonicalWorktreePath(path)))
  const unregistered = missing.filter(
    ({ path }) => !registeredPaths.has(canonicalWorktreePath(path))
  )
  // On Windows a registration written by the other Git names the path in another spelling.
  const kept = new Set(
    await worktreesNotProvenRemoved(
      owner.repo,
      unregistered.map(({ id }) => id)
    )
  )
  return unregistered.flatMap(({ id }) => (kept.has(id) ? [] : [id]))
}

/** Whether a local row names this worktree, by its current ID or one it had before a rename. */
export function orcaStillListsWorktree(
  store: RemovedWorktreeStore,
  repoId: string,
  worktreeId: string
): boolean {
  return worktreeKeysOrcaLists(store, repoId).has(worktreeIdentityKey(worktreeId))
}

function worktreeKeysOrcaLists(store: RemovedWorktreeStore, repoId: string): Set<string> {
  const rows = Object.entries(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID, repoId))
  return new Set(
    rows.flatMap(([id, meta]) => [id, ...(meta.priorWorktreeIds ?? [])].map(worktreeIdentityKey))
  )
}
