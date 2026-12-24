import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR, splitWorktreeId } from '../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  createLocalWorktreeGoneProbe,
  isPathMissing,
  isProbeableLocalPath
} from '../../filesystem/known-sibling-mount-proof'
import { removeWorktreeMetadataForTargets } from '../loading-store/worktree-metadata/worktree-identity-metadata'
import {
  canProveRepoIdsNotWslMoved,
  isRecordedWslMovedRepo
} from '../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { mayBeUnreadWslMoveDrive } from '../moving-wsl-projects/quiescence/wsl-move-unread-drive'
import { isWslMoveProjectSessionFrozen } from '../moving-wsl-projects/quiescence/wsl-move-scope-guard'

// Reclaim externally deleted local checkouts after idle grace; local stat cannot judge remote/WSL paths.
export const WORKTREE_META_GC_GRACE_MS = 30 * 24 * 60 * 60 * 1000
const WORKTREE_META_GC_PROBE_CONCURRENCY = 8

export type StaleWorktreeMetaCandidate = {
  key: string
  meta: WorktreeMeta | undefined
  repo: Repo | undefined
  worktreePath: string
}

type StaleWorktreeMetaOwners = {
  repoById: ReadonlyMap<string, Repo>
  projectIds: ReadonlySet<string>
}

/** Folder-workspace instance keys are workspace records, not checkout metadata; a missing repo is an orphan row. */
function isLocalCheckoutMetaRow(
  key: string,
  meta: WorktreeMeta | undefined,
  repo: Repo | undefined
): boolean {
  return (
    !key.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR) &&
    (!repo || isRepoOnCatalogHost(repo)) &&
    (!meta?.hostId || meta.hostId === LOCAL_EXECUTION_HOST_ID)
  )
}

/** Local repos and checkouts whose presence can prove a missing sibling's volume is mounted. */
function localKnownPaths(state: PersistedState, repoById: ReadonlyMap<string, Repo>): string[] {
  const known: string[] = []
  for (const repo of state.repos) {
    if (isRepoOnCatalogHost(repo)) {
      known.push(repo.path)
    }
  }
  for (const [key, meta] of Object.entries(state.worktreeMeta)) {
    const parsed = splitWorktreeId(key)
    const repo = parsed ? repoById.get(parsed.repoId) : undefined
    if (parsed && repo && isLocalCheckoutMetaRow(key, meta, repo)) {
      known.push(parsed.worktreePath)
    }
  }
  return known.filter((path) => isProbeableLocalPath(path) && !mayBeUnreadWslMoveDrive(path))
}

function collectOwners(state: PersistedState): StaleWorktreeMetaOwners {
  const repoById = new Map<string, Repo>()
  for (const repo of state.repos) {
    repoById.set(repo.id, repo)
  }
  const projectIds = new Set<string>()
  for (const project of state.projects ?? []) {
    projectIds.add(project.id)
  }
  return { repoById, projectIds }
}

function staleCandidate(
  state: PersistedState,
  owners: StaleWorktreeMetaOwners,
  key: string,
  now: number
): StaleWorktreeMetaCandidate | null {
  if (!Object.hasOwn(state.worktreeMeta, key)) {
    return null
  }
  const parsed = splitWorktreeId(key)
  if (!parsed) {
    return null
  }
  const { repoId: ownerId, worktreePath } = parsed
  const meta = state.worktreeMeta[key]
  const repo = owners.repoById.get(ownerId)
  if (!repo && owners.projectIds.has(ownerId)) {
    return null
  }
  // A moved repo's checkouts are in its distro: an unmapped drive reads as a deleted folder.
  if (
    isRecordedWslMovedRepo(ownerId) ||
    isWslMoveProjectSessionFrozen({ repoId: ownerId }) ||
    mayBeUnreadWslMoveDrive(worktreePath) ||
    (repo && mayBeUnreadWslMoveDrive(repo.path)) ||
    (!repo && !canProveRepoIdsNotWslMoved())
  ) {
    return null
  }
  // An archived workspace's checkout is missing on purpose; its row is the workspace.
  if (!isLocalCheckoutMetaRow(key, meta, repo) || meta?.archivedCheckout) {
    return null
  }
  if (!isProbeableLocalPath(worktreePath)) {
    return null
  }
  // Missing timestamps cannot prove grace elapsed; check age before expensive/NFS stats.
  const newestTouch = Math.max(meta?.lastActivityAt ?? 0, meta?.createdAt ?? 0)
  if (newestTouch === 0 || now - newestTouch < WORKTREE_META_GC_GRACE_MS) {
    return null
  }
  return { key, meta, repo, worktreePath }
}

/** Reads only; the store applies the result with removeStillStaleWorktreeMeta. */
export async function findDeletedStaleWorktreeMeta(
  state: PersistedState,
  now: number
): Promise<StaleWorktreeMetaCandidate[]> {
  const owners = collectOwners(state)
  const candidates: StaleWorktreeMetaCandidate[] = []
  for (const key of Object.keys(state.worktreeMeta)) {
    const candidate = staleCandidate(state, owners, key, now)
    if (candidate) {
      candidates.push(candidate)
    }
  }
  if (candidates.length === 0) {
    return []
  }
  const isWorktreeGone = createLocalWorktreeGoneProbe(() => localKnownPaths(state, owners.repoById))
  const deleted = await mapWithConcurrency(
    candidates,
    WORKTREE_META_GC_PROBE_CONCURRENCY,
    // An orphan row has no repo volume to prove mounted; its missing folder is enough.
    ({ repo, worktreePath }) =>
      repo ? isWorktreeGone(repo.path, worktreePath) : isPathMissing(worktreePath)
  )
  return candidates.filter((_, index) => deleted[index])
}

/** A row written or re-owned while the probes ran is kept: the write is newer than the probe. */
export function removeStillStaleWorktreeMeta(
  state: PersistedState,
  deleted: readonly StaleWorktreeMetaCandidate[],
  now: number
): string[] {
  const owners = collectOwners(state)
  const removed: string[] = []
  for (const probed of deleted) {
    const current = staleCandidate(state, owners, probed.key, now)
    if (!current || current.meta !== probed.meta || current.repo !== probed.repo) {
      continue
    }
    const { key } = current
    delete state.worktreeMeta[key]
    delete state.worktreeLineageById[key]
    delete state.workspaceLineageByChildKey[worktreeWorkspaceKey(key)]
    delete state.crossStoreLineageByChildKey?.[worktreeWorkspaceKey(key)]
    removed.push(key)
  }
  // Remove identity aliases too or future worktrees at the same path could inherit dead metadata.
  // One batched pass: each removal call scans every alias.
  removeWorktreeMetadataForTargets(
    state,
    removed.map((worktreeId) => ({ worktreeId, hostId: LOCAL_EXECUTION_HOST_ID }))
  )
  return removed
}
