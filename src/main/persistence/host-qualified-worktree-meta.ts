import {
  noteWorkspaceRemovedInOrca,
  type WorkspaceRemovalNote
} from '../workspaces/removal/workspaces-removed-in-orca'
import {
  createRepoRowExecutionHostLookup,
  type RepoRowExecutionHostLookup
} from '#shared/execution-host/worktree-execution-host-resolution'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isLocalOnlyWorktreeMetaId } from '#shared/worktree/metadata/local-only-worktree-meta-ids'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { WORKTREE_ID_SEPARATOR } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '#shared/worktree/host-qualified-identity'

/** Partial listing stores may lack host accessors; real Stores always provide them. */
export type HostQualifiedWorktreeMetaStore = {
  getAllWorktreeMeta: () => Record<string, WorktreeMeta>
  getWorktreeMetaForHost?: (
    worktreeId: string,
    executionHostId: ExecutionHostId
  ) => WorktreeMeta | undefined
  getAllWorktreeMetaForHost?: (
    executionHostId: ExecutionHostId,
    repoId?: string
  ) => Record<string, WorktreeMeta>
}

export function readAllWorktreeMetaForHost<
  TMeta extends { hostId?: ExecutionHostId } = WorktreeMeta
>(
  store: {
    getAllWorktreeMeta: () => Record<string, TMeta>
    getAllWorktreeMetaForHost?: (
      executionHostId: ExecutionHostId,
      repoId?: string
    ) => Record<string, TMeta>
  },
  executionHostId: ExecutionHostId,
  repoId?: string
): Record<string, TMeta> {
  const qualified = store.getAllWorktreeMetaForHost?.(executionHostId, repoId)
  if (qualified) {
    return qualified
  }
  const projected: Record<string, TMeta> = {}
  const allMeta = store.getAllWorktreeMeta()
  const repoPrefix = repoId !== undefined ? `${repoId}${WORKTREE_ID_SEPARATOR}` : undefined
  for (const worktreeId in allMeta) {
    if (
      !Object.hasOwn(allMeta, worktreeId) ||
      (repoId !== undefined && !worktreeId.startsWith(repoPrefix!) && worktreeId !== repoId)
    ) {
      continue
    }
    const meta = allMeta[worktreeId]!
    if (!meta.hostId || meta.hostId === executionHostId) {
      projected[worktreeId] = meta
    }
  }
  return projected
}

/** Never fall back to locator-only reads: same-id rows on other hosts may own that metadata. */
export function readWorktreeMetaForHost(
  store: Pick<HostQualifiedWorktreeMetaStore, 'getWorktreeMetaForHost'>,
  worktreeId: string,
  executionHostId: ExecutionHostId
): WorktreeMeta | undefined {
  return store.getWorktreeMetaForHost?.(worktreeId, executionHostId)
}

export function readAllWorktreeMetaForRepo(
  store: Pick<HostQualifiedWorktreeMetaStore, 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost'>,
  repo: Pick<Repo, 'connectionId' | 'executionHostId'> & { id?: string }
): Record<string, WorktreeMeta> {
  return readAllWorktreeMetaForHost(store, getRepoExecutionHostId(repo), repo.id)
}

export function readWorktreeMetaForRepo(
  store: Pick<HostQualifiedWorktreeMetaStore, 'getWorktreeMetaForHost'>,
  worktreeId: string,
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): WorktreeMeta | undefined {
  return readWorktreeMetaForHost(store, worktreeId, getRepoExecutionHostId(repo))
}

/** The same row without `readWorktreeMetaForRepo`'s upgrade of legacy metadata, which saves. */
export function peekWorktreeMetaForRepo(
  store: { peekWorktreeMetaForHost?: HostQualifiedWorktreeMetaStore['getWorktreeMetaForHost'] },
  worktreeId: string,
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): WorktreeMeta | undefined {
  return store.peekWorktreeMetaForHost?.(worktreeId, getRepoExecutionHostId(repo))
}

/** Resolve stamped or sole-repo ownership; ambiguous same-id hosts remain undefined. */
export function resolveWorktreeMetaOwner(
  store: {
    getWorktreeMeta: (worktreeId: string) => { hostId?: ExecutionHostId } | undefined
    getRepos: () => readonly Repo[]
  },
  worktreeId: string,
  repoLookup?: RepoRowExecutionHostLookup<Repo>
): HostWorktreeTarget | undefined {
  // Local-only IDs have no backing repo from which to infer an owner.
  if (isLocalOnlyWorktreeMetaId(worktreeId)) {
    return hostWorktreeTarget({ id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID })
  }
  const repos = repoLookup ?? createRepoRowExecutionHostLookup(store.getRepos())
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const owners = repos.rowsFor(repoId)
  // The first writer stamp cannot disambiguate same-id repos on multiple hosts.
  if (repos.registrationHostsFor(repoId).size > 1) {
    return undefined
  }
  const stamped = store.getWorktreeMeta(worktreeId)?.hostId
  if (stamped) {
    return hostWorktreeTarget({ id: worktreeId, hostId: stamped })
  }
  return owners[0] ? hostWorktreeTargetForRepo(worktreeId, owners[0]) : undefined
}

export function worktreeRowTarget(
  store: Parameters<typeof resolveWorktreeMetaOwner>[0],
  worktree: { id: string; hostId?: ExecutionHostId }
): HostWorktreeTarget | undefined {
  return worktree.hostId
    ? hostWorktreeTarget({ id: worktree.id, hostId: worktree.hostId })
    : resolveWorktreeMetaOwner(store, worktree.id)
}

/** Prefer explicit host, then saved stamp; only unstamped rows may be removed across all hosts. */
export function removeWorktreeMetaRow(
  store: {
    getWorktreeMeta: (worktreeId: string) => WorktreeMeta | undefined
    removeWorktreeMeta: (target: HostWorktreeTarget) => void
    removeUnhostedWorktreeMeta?: (worktreeId: string) => boolean
  },
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  note?: WorkspaceRemovalNote
): void {
  const owner = hostId ?? store.getWorktreeMeta(worktreeId)?.hostId
  noteWorkspaceRemovedInOrca(worktreeId, owner, note)
  if (owner) {
    store.removeWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: owner }))
  } else {
    store.removeUnhostedWorktreeMeta?.(worktreeId)
  }
}

export function hostWorktreeTargetForRepo(
  worktreeId: string,
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): HostWorktreeTarget {
  return hostWorktreeTarget({ id: worktreeId, hostId: getRepoExecutionHostId(repo) })
}
