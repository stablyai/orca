import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'
import type { SshPendingPtyKill } from '../../../../shared/remote-runtime/ssh/ssh-pending-pty-kill'
import type { SshRemotePtyLease } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { PtyRetirementEvidence } from '../../../pty/process-retirement/pty-exit-proof'
import {
  getSshRemotePtyLeases as getSshRemotePtyLeasesOperation,
  markSshRemotePtyLease as markSshRemotePtyLeaseOperation,
  removeSshRemotePtyLeases as removeSshRemotePtyLeasesOperation,
  setSshRemotePtyLeasePendingKill as setSshRemotePtyLeasePendingKillOperation,
  type SshPtyLeaseOperations
} from '../../leasing-ssh-ptys/ssh-pty-lease-operations'
import {
  clearSshRemotePtyBindingsForLeases as clearSshRemotePtyBindingsForLeasesOperation,
  clearSshRemotePtyBindingsForTarget as clearSshRemotePtyBindingsForTargetOperation,
  type SshPtyBindingCleanupOperations
} from '../../leasing-ssh-ptys/ssh-pty-binding-cleanup'

import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteFlushBarrierOperations } from '../profile-writing/write-flush-barriers'
import type { TerminalBindingRecoveryOperations } from '../terminal-bindings/terminal-binding-recovery'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

type SshLeaseRecoveryOperationsRuntime = Pick<StoreRuntimeState, 'changes' | 'state'>

export class SshLeaseRecoveryOperations {
  constructor(
    private readonly runtime: SshLeaseRecoveryOperationsRuntime,
    private readonly flushBarriers: WriteFlushBarrierOperations,
    private readonly bindingRecovery: TerminalBindingRecoveryOperations,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  getSshRemotePtyLeases(targetId?: string): SshRemotePtyLease[] {
    return getSshRemotePtyLeasesOperation(this.runtime.state, targetId)
  }

  markSshRemotePtyLease(targetId: string, ptyId: string, evidence: PtyRetirementEvidence): void {
    markSshRemotePtyLeaseOperation(this.getSshPtyLeaseOperations(), targetId, ptyId, evidence)
  }

  setSshRemotePtyLeasePendingKill(
    targetId: string,
    ptyId: string,
    pendingKill: SshPendingPtyKill | null
  ): void {
    setSshRemotePtyLeasePendingKillOperation(
      this.getSshPtyLeaseOperations(),
      targetId,
      ptyId,
      pendingKill
    )
  }

  removeSshRemotePtyLeases(targetId: string): void {
    removeSshRemotePtyLeasesOperation(this.getSshPtyLeaseOperations(), targetId)
  }

  private getSshPtyBindingCleanupOperations(): SshPtyBindingCleanupOperations {
    return {
      state: this.runtime.state,
      toComparablePtyId: (targetId, ptyId) =>
        this.bindingRecovery.getRelayPtyIdForSshLeaseComparison(targetId, ptyId),
      scheduleSave: () => this.scheduling.scheduleSave(WORKSPACE_SESSION_DOMAINS)
    }
  }

  private getSshPtyLeaseOperations(): SshPtyLeaseOperations {
    return {
      state: this.runtime.state,
      toStoredPtyId: (targetId, ptyId) =>
        this.bindingRecovery.getRelayPtyIdForSshLeaseStorage(targetId, ptyId),
      toComparablePtyId: (targetId, ptyId) =>
        this.bindingRecovery.getRelayPtyIdForSshLeaseComparison(targetId, ptyId),
      clearBindingsForTarget: (targetId) =>
        clearSshRemotePtyBindingsForTargetOperation(
          this.getSshPtyBindingCleanupOperations(),
          targetId
        ),
      clearBindingsForLeases: (targetId, leases) =>
        clearSshRemotePtyBindingsForLeasesOperation(
          this.getSshPtyBindingCleanupOperations(),
          targetId,
          leases
        ),
      flush: () => {
        this.runtime.changes.markDomains('sshRemotePtyLeases')
        this.flushBarriers.flush()
      }
    }
  }
}
