import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { SshPendingPtyKill } from '../../../shared/remote-runtime/ssh/ssh-pending-pty-kill'
import type { SshRemotePtyLease } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { PtyRetirementEvidence } from '../../pty/process-retirement/pty-exit-proof'
import { sshRemotePtyLeaseAllowsReattach } from '../../../shared/remote-runtime/ssh/ssh-types'
import { invalidateLocalWorktreeMetadataPruneInputsForOwners } from '../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { pruneRetiredSshRemotePtyLeaseTombstones } from './ssh-pty-lease-tombstone-retention'

// Only relay-era profiles contain leases; this build retires existing records without creating more.
export type SshPtyLeaseOperations = {
  state: PersistedState
  toStoredPtyId: (targetId: string, ptyId: string) => string
  toComparablePtyId: (targetId: string, ptyId: string) => string
  clearBindingsForTarget: (targetId: string) => void
  clearBindingsForLeases: (targetId: string, leases: SshRemotePtyLease[]) => boolean
  flush: () => void
}

export function getSshRemotePtyLeases(
  state: PersistedState,
  targetId?: string
): SshRemotePtyLease[] {
  const leases = state.sshRemotePtyLeases ?? []
  return leases.filter((lease) => targetId === undefined || lease.targetId === targetId)
}

/** Terminated means explicit close or proven exit; route loss remains expired and preserves bindings. */
export function markSshRemotePtyLease(
  operations: SshPtyLeaseOperations,
  targetId: string,
  ptyId: string,
  // Require typed retirement evidence even though this writer does not inspect it.
  _evidence: PtyRetirementEvidence
): void {
  const state = 'terminated'
  const relayPtyId = operations.toStoredPtyId(targetId, ptyId)
  const lease = operations.state.sshRemotePtyLeases?.find(
    (entry) => entry.targetId === targetId && entry.ptyId === relayPtyId
  )
  if (!lease) {
    return
  }
  const stateChanged = lease.state !== state
  if (stateChanged) {
    lease.state = state
    lease.updatedAt = Date.now()
  }
  const bindingsCleared = operations.clearBindingsForLeases(targetId, [lease])
  // Scrub bindings before removing newly unreachable tombstones.
  const tombstonesPruned = pruneRetiredSshRemotePtyLeaseTombstones(operations, targetId)
  if (stateChanged || bindingsCleared || tombstonesPruned) {
    operations.flush()
  }
}

export function setSshRemotePtyLeasePendingKill(
  operations: SshPtyLeaseOperations,
  targetId: string,
  ptyId: string,
  pendingKill: SshPendingPtyKill | null
): void {
  const relayPtyId = operations.toStoredPtyId(targetId, ptyId)
  const lease = operations.state.sshRemotePtyLeases?.find(
    (entry) => entry.targetId === targetId && entry.ptyId === relayPtyId
  )
  if (!lease || (!pendingKill && !lease.pendingKill)) {
    return
  }
  if (pendingKill) {
    lease.pendingKill = pendingKill
  } else {
    delete lease.pendingKill
  }
  lease.updatedAt = Date.now()
  operations.flush()
}

export function removeSshRemotePtyLeases(
  operations: SshPtyLeaseOperations,
  targetId: string
): void {
  operations.state.sshRemotePtyLeases ??= []
  operations.clearBindingsForTarget(targetId)
  const removed = operations.state.sshRemotePtyLeases.filter((lease) => lease.targetId === targetId)
  if (removed.length === 0) {
    return
  }
  operations.state.sshRemotePtyLeases = operations.state.sshRemotePtyLeases.filter(
    (lease) => lease.targetId !== targetId
  )
  // Only reattachable leases pin their workspace's metadata.
  invalidateLocalWorktreeMetadataPruneInputsForOwners(
    removed.filter(sshRemotePtyLeaseAllowsReattach).map((lease) => lease.worktreeId),
    'ssh-pty-leases-removed'
  )
  operations.flush()
}
