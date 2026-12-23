import type { Worktree } from '../../../../../shared/worktree/types'
import {
  canonicalExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  resolveWorktreeExecutionHost,
  type ExecutionHostOwnerRow
} from '../../../../../shared/execution-host/worktree-execution-host-resolution'
import {
  findIndexedWorktreeOwnerForHost,
  resolveIndexedWorktreeOwner
} from './worktree-runtime-owner-index'
import { worktreeOwnerHostIds } from './workspace-catalog-owner-index'
import { getIndexedRepoExecutionHostLookup } from './repo-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

type WorktreeOwnerRow = Pick<Worktree, 'id' | 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>

/** A paired runtime and its physical SSH host can serve the same qualified workspace. */
export function isExecutionHostForWorktree(
  state: {
    worktreesByRepo?: Record<string, readonly WorktreeOwnerRow[]>
    repos?: readonly ExecutionHostOwnerRow[]
  },
  worktreeId: string,
  worktreeHostId: ExecutionHostId,
  executionHostId: ExecutionHostId | 'foreign' | null
): boolean {
  if (executionHostId === worktreeHostId) {
    return true
  }
  if (!executionHostId || executionHostId === 'foreign') {
    return false
  }
  const owner = resolveQualifiedWorktreeExecutionOwner(
    selectWorktreesByRepo(state),
    state.repos,
    worktreeId,
    worktreeHostId
  )
  return owner?.ownHostIds.includes(executionHostId) ?? false
}

/** Qualify legacy repo proof without changing the raw index's absent-host compatibility rule. */
export function resolveQualifiedWorktreeExecutionOwner<W extends WorktreeOwnerRow>(
  worktreesByRepo: Record<string, readonly W[]> | undefined,
  repos: readonly ExecutionHostOwnerRow[] | undefined,
  worktreeId: string,
  hostId?: ExecutionHostId | null
) {
  const indexed = resolveIndexedWorktreeOwner(worktreesByRepo, worktreeId)
  const worktree =
    (hostId ? findIndexedWorktreeOwnerForHost(worktreesByRepo, worktreeId, hostId) : null) ??
    (indexed.kind === 'resolved'
      ? findIndexedWorktreeOwnerForHost(
          worktreesByRepo,
          worktreeId,
          worktreeOwnerHostIds(indexed.owner)[0]
        )
      : null)
  if (!worktree) {
    return null
  }
  const lookup = getIndexedRepoExecutionHostLookup(repos)
  const owner = resolveWorktreeExecutionHost(lookup, {
    repoId: worktree.repoId,
    hostId: worktree.runtimeOwnerEnvironmentId?.trim()
      ? worktreeOwnerHostIds(worktree)[0]
      : worktree.hostId
  })
  if (
    owner.kind !== 'resolved' ||
    (hostId &&
      (worktree.runtimeOwnerEnvironmentId?.trim()
        ? !worktreeOwnerHostIds(worktree).includes(hostId)
        : owner.hostId !== hostId))
  ) {
    return null
  }
  const selectedOwner =
    hostId && hostId !== owner.hostId
      ? resolveWorktreeExecutionHost(lookup, { repoId: worktree.repoId, hostId })
      : owner
  if (selectedOwner.kind !== 'resolved') {
    return null
  }
  // Two paired servers can reach one SSH host; its panes then prove neither copy.
  const ownHostIds = worktree.runtimeOwnerEnvironmentId?.trim()
    ? worktreeOwnerHostIds(worktree).filter((id) =>
        findIndexedWorktreeOwnerForHost(worktreesByRepo, worktreeId, id)
      )
    : [owner.hostId]
  return {
    ...selectedOwner,
    worktree,
    /** Every host whose panes surely belong to this copy, spelled as panes spell them. */
    ownHostIds: ownHostIds.map((id) => canonicalExecutionHostId(id) ?? id)
  }
}
