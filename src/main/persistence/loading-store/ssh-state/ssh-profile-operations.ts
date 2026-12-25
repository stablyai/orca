import type {
  RemovedSshTargetTombstone,
  SshTarget
} from '../../../../shared/remote-runtime/ssh/ssh-types'
import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'
import { WORKTREE_METADATA_DOMAINS } from '../../profile-save-domains'
import {
  type SshTargetStateOperations,
  addDeletedSshConfigAlias as addDeletedSshConfigAliasOperation,
  addRemovedSshTargetTombstone as addRemovedSshTargetTombstoneOperation,
  addSshTarget as addSshTargetOperation,
  clearDeletedSshConfigAliases as clearDeletedSshConfigAliasesOperation,
  getDeletedSshConfigAliases as getDeletedSshConfigAliasesOperation,
  getRemovedSshTargetTombstones as getRemovedSshTargetTombstonesOperation,
  getSshTarget as getSshTargetOperation,
  getSshTargets as getSshTargetsOperation,
  removeDeletedSshConfigAlias as removeDeletedSshConfigAliasOperation,
  removeRemovedSshTargetTombstone as removeRemovedSshTargetTombstoneOperation,
  releaseRemovedSshTargetTombstone as releaseRemovedSshTargetTombstoneOperation,
  removeSshTarget as removeSshTargetOperation,
  updateSshTarget as updateSshTargetOperation
} from '../../leasing-ssh-ptys/ssh-target-state'
import {
  reassignSshTargetId as reassignSshTargetIdOperation,
  type SshTargetReassignmentOperations
} from '../../leasing-ssh-ptys/ssh-target-reassignment'
import { allocateSshTargetGeneration as allocateSshTargetGenerationOperation } from '../../scheduling-automations/automation-owner-projection'

import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import type { RepoCatalog } from '../project-catalog/repo-catalog'
import { forgetSshConnectionGeneration } from '../../../ssh/connection/authority/ssh-connection-generation'

type SshProfileOperationsRuntime = Pick<StoreRuntimeState, 'protectedSecrets' | 'state'>

/** Re-adopting an SSH target rewrites every record that names the old target. */
const SSH_TARGET_REASSIGNMENT_DOMAINS = [
  'repos',
  'projects',
  'projectHostSetups',
  ...WORKTREE_METADATA_DOMAINS,
  ...WORKSPACE_SESSION_DOMAINS,
  'ui',
  'retiredWorktreeNamesByNamespace',
  'folderWorkspaces',
  'projectGroups',
  'automations',
  'automationRuns',
  'sshRemotePtyLeases',
  'sshPtyConsumerRecoveries'
]

export class SshProfileOperations {
  constructor(
    private readonly runtime: SshProfileOperationsRuntime,
    private readonly scheduling: WriteSchedulingOperations,
    private readonly catalog: RepoCatalog,
    private readonly forgetSessionSaveBaseline: () => void
  ) {}

  getSshTargets(): SshTarget[] {
    return getSshTargetsOperation(this.runtime.state)
  }

  getSshTarget(id: string): SshTarget | undefined {
    return getSshTargetOperation(this.runtime.state, id)
  }

  addSshTarget(target: SshTarget): void {
    addSshTargetOperation(this.getSshTargetStateOperations(), target)
  }

  updateSshTarget(id: string, updates: Partial<Omit<SshTarget, 'id'>>): SshTarget | null {
    return updateSshTargetOperation(this.getSshTargetStateOperations(), id, updates)
  }

  removeSshTarget(id: string): void {
    const existed = this.getSshTarget(id) !== undefined
    removeSshTargetOperation(this.getSshTargetStateOperations(), id)
    if (existed) {
      forgetSshConnectionGeneration(id)
    }
  }

  allocateSshTargetGeneration(): number {
    return allocateSshTargetGenerationOperation(this.runtime.state, () =>
      this.scheduling.scheduleSave(['sshTargetGenerationCounter'])
    )
  }

  getDeletedSshConfigAliases(): string[] {
    return getDeletedSshConfigAliasesOperation(this.runtime.state)
  }

  addDeletedSshConfigAlias(alias: string): void {
    addDeletedSshConfigAliasOperation(this.getSshTargetStateOperations(), alias)
  }

  removeDeletedSshConfigAlias(alias: string): void {
    removeDeletedSshConfigAliasOperation(this.getSshTargetStateOperations(), alias)
  }

  clearDeletedSshConfigAliases(): void {
    clearDeletedSshConfigAliasesOperation(this.getSshTargetStateOperations())
  }

  getRemovedSshTargetTombstones(): RemovedSshTargetTombstone[] {
    return getRemovedSshTargetTombstonesOperation(this.runtime.state)
  }

  addRemovedSshTargetTombstone(tombstone: RemovedSshTargetTombstone): void {
    addRemovedSshTargetTombstoneOperation(this.getSshTargetStateOperations(), tombstone)
  }

  releaseRemovedSshTargetTombstone(oldTargetId: string): void {
    releaseRemovedSshTargetTombstoneOperation(this.getSshTargetStateOperations(), oldTargetId)
  }

  removeRemovedSshTargetTombstone(oldTargetId: string): void {
    removeRemovedSshTargetTombstoneOperation(this.getSshTargetStateOperations(), oldTargetId)
  }

  reassignSshTargetId(oldTargetId: string, newTargetId: string): string[] {
    const operations: SshTargetReassignmentOperations = {
      state: this.runtime.state,
      protectedSecrets: this.runtime.protectedSecrets,
      syncProjectHostSetupCompatibilityState: () => this.catalog.syncProjectHostSetups(),
      scheduleSave: () => this.scheduling.scheduleSave(SSH_TARGET_REASSIGNMENT_DOMAINS)
    }
    const repoIds = reassignSshTargetIdOperation(operations, oldTargetId, newTargetId)
    this.forgetSessionSaveBaseline()
    return repoIds
  }

  private getSshTargetStateOperations(): SshTargetStateOperations {
    return {
      state: this.runtime.state,
      protectedSecrets: this.runtime.protectedSecrets,
      scheduleSave: (domains) => this.scheduling.scheduleSave(domains)
    }
  }
}
