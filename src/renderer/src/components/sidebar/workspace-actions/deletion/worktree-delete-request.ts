import { worktreeCopyOwnerKey } from '@/store/slices/worktrees/metadata/worktree-copy-review-clear'
import type { ConfirmedUnsavedDiscards } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { PreservedBranchCleanup } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import { normalizeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeRemovalTarget } from '../../../../../../shared/worktree/removal/removal'

export type WorktreeBatchDeleteOptions = {
  forceConfirm?: boolean
  forceOnConfirm?: boolean
  onDeleted?: (targets: WorktreeRemovalTarget[]) => void
}

type WorktreeCopy = Pick<Worktree, 'instanceId' | 'hostId' | 'runtimeOwnerEnvironmentId'>

/** The host and paired server ride along because `id` alone repeats across them (STA-4343). */
export type WorktreeDeleteIdentity = Pick<Worktree, 'id'> & WorktreeCopy

export type WorktreeDeleteOptions = {
  forceConfirm?: boolean
  /** The row the user picked; a replacement or another machine's copy is refused. */
  expectedIdentity?: WorktreeDeleteIdentity
  /** Pin deletion to the confirmed host because workspace IDs repeat across hosts. */
  expectedHostId?: ExecutionHostId
}

export type WorktreeDeleteWithToastOptions = {
  force?: boolean
  onForceDeleted?: (target: WorktreeRemovalTarget) => void
  onPreservedBranch?: (branch: PreservedBranchCleanup) => void
  suppressPreservedBranchToast?: boolean
  snapshotPruneBatchId?: string
  confirmedDiscards?: ConfirmedUnsavedDiscards
  /** Throws when the confirmed workspace is gone; runs before every destructive send. */
  assertBeforeDispatch?: () => void
}

function isSameWorktreeOwner(current: WorktreeCopy, expected: WorktreeCopy): boolean {
  return worktreeCopyOwnerKey(current) === worktreeCopyOwnerKey(expected)
}

/** Whether a row is still the exact copy a delete was confirmed for. */
export function isConfirmedWorktree(current: WorktreeCopy, confirmed: WorktreeCopy): boolean {
  return current.instanceId === confirmed.instanceId && isSameWorktreeOwner(current, confirmed)
}

/** For retries, where the row may be gone: false only on proof that another copy took its place. */
export function isSameWorktreeCopy(
  current: WorktreeCopy | undefined,
  expected: WorktreeCopy | undefined
): boolean {
  return (
    !current ||
    !expected ||
    (isSameWorktreeOwner(current, expected) &&
      isSameWorktreeInstance(current.instanceId, expected.instanceId))
  )
}

/** False only on proof of a replacement: rows can gain an instance id after discovery or migration. */
export function isSameWorktreeInstance(
  current: string | undefined,
  expected: string | undefined
): boolean {
  return !current || !expected || current === expected
}

export function toWorktreeDeleteIdentities(
  worktrees: readonly WorktreeDeleteIdentity[]
): WorktreeDeleteIdentity[] {
  return worktrees.map(({ id, instanceId, hostId, runtimeOwnerEnvironmentId }) => ({
    id,
    instanceId,
    hostId,
    runtimeOwnerEnvironmentId
  }))
}

export type WorktreeDeleteTargetLookup = (
  worktreeId: string,
  hostId: ExecutionHostId | undefined
) => Worktree | undefined

export function resolveWorktreeBatchDeleteTargets(
  requestedWorktrees: readonly string[] | readonly WorktreeDeleteIdentity[],
  lookupTarget: WorktreeDeleteTargetLookup,
  options: { includeMainWorktrees?: boolean } = {}
): Worktree[] | null {
  // Deduplicate by ID and host so a same-ID twin cannot disappear from the confirmed batch.
  const uniqueRequests = Array.from(
    new Map(
      requestedWorktrees.map((request) => {
        const key = typeof request === 'string' ? request : `${request.hostId ?? ''}|${request.id}`
        return [key, request] as const
      })
    ).values()
  )
  const targets: Worktree[] = []
  for (const request of uniqueRequests) {
    const worktreeId = typeof request === 'string' ? request : request.id
    // Resolve an explicit host exactly so remote deletion cannot fall through to a local twin.
    const target =
      lookupTarget(worktreeId, typeof request === 'string' ? undefined : request.hostId) ?? null
    if (typeof request !== 'string' && (!target || !isConfirmedWorktree(target, request))) {
      return null
    }
    if (target && (options.includeMainWorktrees || !target.isMainWorktree)) {
      targets.push(target)
    }
  }
  return targets
}

export function readWorktreeDeleteIdentities(value: unknown): WorktreeDeleteIdentity[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || !('id' in entry) || typeof entry.id !== 'string') {
      return []
    }
    const instanceId = 'instanceId' in entry ? entry.instanceId : undefined
    if (instanceId !== undefined && typeof instanceId !== 'string') {
      return []
    }
    const hostId = normalizeExecutionHostId(
      'hostId' in entry && typeof entry.hostId === 'string' ? entry.hostId : null
    )
    const runtimeOwnerEnvironmentId =
      'runtimeOwnerEnvironmentId' in entry ? entry.runtimeOwnerEnvironmentId : undefined
    if (runtimeOwnerEnvironmentId !== undefined && typeof runtimeOwnerEnvironmentId !== 'string') {
      return []
    }
    return [{ id: entry.id, instanceId, ...(hostId ? { hostId } : {}), runtimeOwnerEnvironmentId }]
  })
}
