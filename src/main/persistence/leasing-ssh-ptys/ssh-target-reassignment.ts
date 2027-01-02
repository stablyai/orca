import { replaceWorkspaceSessionPartitions } from '../restoring-sessions/workspace-session-partition-replacement'
import type { ProjectHostSetup } from '#shared/project/project-types'
import { toSshExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  migrateFolderWorkspaceHostSshTargetId,
  migrateUiHostScopeSshTargetId,
  migrateWorkspaceSessionSshTargetId
} from '../../ssh/targets/ssh-target-id-migration'
import type { ProtectedSecretPersistence } from '../../credentials/protected-secret-persistence'
import { sshPtyOwnerLeaseSecretSlot } from '../../credentials/protected-secret-persistence'
import {
  migrateRetirementNamespaceHostIdentity,
  sshHostIdentity
} from '../../workspaces/removal/retirement/worktree-retirement-namespace'
import {
  migrateAutomationHostFilterSshTargetId,
  migrateAutomationsForSshReadoption
} from '../../automations/ownership/automation-ssh-readoption-migration'
import { automationIdsPinnedToSshTarget } from '../scheduling-automations/automation-owner-projection'
import { reassignCanonicalWorktreeMetadataHost } from './canonical-worktree-host-reassignment'

export type SshTargetReassignmentOperations = {
  state: PersistedState
  protectedSecrets: Pick<ProtectedSecretPersistence, 'removeRetainedBlob'>
  syncProjectHostSetupCompatibilityState: () => void
  scheduleSave: () => void
}

/** Copy endpoint history but move obsolete row-ID namespaces after target rotation. */
function migrateRetirementNamespaces(
  state: PersistedState,
  oldTargetId: string,
  newTargetId: string
): boolean {
  const newTarget = state.sshTargets.find((target) => target.id === newTargetId)
  if (!newTarget) {
    return false
  }
  const tombstone = state.removedSshTargetTombstones?.find(
    (entry) => entry.oldTargetId === oldTargetId
  )
  return migrateRetirementNamespaceHostIdentity(state.retiredWorktreeNamesByNamespace, {
    // Removed row IDs have no remaining owner.
    moveFrom: [toSshExecutionHostId(oldTargetId)],
    // Another target may still use the old endpoint; retain its history.
    copyFrom: tombstone ? [sshHostIdentity(tombstone)] : [],
    to: sshHostIdentity(newTarget)
  })
}

type TargetMove = {
  oldTargetId: string
  newTargetId: string
  oldHostId: ExecutionHostId
  newHostId: ExecutionHostId
}

function reassignRepos(
  state: PersistedState,
  { oldTargetId, newTargetId, oldHostId, newHostId }: TargetMove
): string[] {
  const repoIds = new Set<string>()
  for (const repo of state.repos) {
    const matchesConnection = repo.connectionId === oldTargetId
    const matchesHost = repo.executionHostId === oldHostId
    if (!matchesConnection && !matchesHost) {
      continue
    }
    if (matchesConnection) {
      repo.connectionId = newTargetId
    }
    // Unstamped legacy repos derive host identity from connectionId.
    if (matchesHost) {
      repo.executionHostId = newHostId
    }
    repoIds.add(repo.id)
  }
  return [...repoIds]
}

function reassignWorktreeMetadata(
  state: PersistedState,
  oldHostId: ExecutionHostId,
  newHostId: ExecutionHostId
): boolean {
  // Recover canonical-only metadata before rewriting locator aliases.
  const identityResult = reassignCanonicalWorktreeMetadataHost(state, oldHostId, newHostId)
  let changed = identityResult.changed
  for (const [worktreeId, meta] of Object.entries(state.worktreeMeta)) {
    if (meta.hostId === oldHostId && !identityResult.preservedWorktreeIds.has(worktreeId)) {
      state.worktreeMeta[worktreeId] = { ...meta, hostId: newHostId }
      changed = true
    }
  }
  return changed
}

/** Publishes replacements: rollback of an in-flight session write keeps the previous objects. */
function reassignWorkspaceSessions(
  state: PersistedState,
  { oldTargetId, newTargetId, oldHostId, newHostId }: TargetMove
): boolean {
  const localSession = migrateWorkspaceSessionSshTargetId(
    state.workspaceSession,
    oldTargetId,
    newTargetId
  )
  if (localSession) {
    state.workspaceSession = localSession
  }
  const published = state.workspaceSessionsByHostId
  let partitions = replaceWorkspaceSessionPartitions(published, (session) =>
    migrateWorkspaceSessionSshTargetId(session, oldTargetId, newTargetId)
  )
  // Host-keyed partitions follow the new ID; existing destinations win.
  const oldPartition = partitions?.[oldHostId]
  if (partitions && oldPartition) {
    // Rekey the private copy when there is one; never the published map.
    const rekeyed = partitions === published ? { ...partitions } : partitions
    delete rekeyed[oldHostId]
    rekeyed[newHostId] ??= oldPartition
    partitions = rekeyed
  }
  if (partitions !== published) {
    state.workspaceSessionsByHostId = partitions
  }
  return Boolean(localSession) || partitions !== published
}

function reassignFolderWorkspacesAndAutomations(
  state: PersistedState,
  oldTargetId: string,
  newTargetId: string
): boolean {
  // Read before the folder workspaces move: their host decides which automations are pinned.
  const workspacePinnedAutomationIds = automationIdsPinnedToSshTarget(state, oldTargetId)
  const foldersChanged = migrateFolderWorkspaceHostSshTargetId(state, oldTargetId, newTargetId)
  const automationsChanged = migrateAutomationsForSshReadoption({
    automations: state.automations ?? [],
    automationRuns: state.automationRuns ?? [],
    replaceAutomationRuns: (runs) => {
      state.automationRuns = runs
    },
    oldTargetId,
    newTargetId,
    workspacePinnedAutomationIds,
    newTargetGeneration: (state.sshTargets ?? []).find((target) => target.id === newTargetId)
      ?.generation
  })
  return foldersChanged || automationsChanged
}

function reassignPtyLeases(
  { state, protectedSecrets }: SshTargetReassignmentOperations,
  oldTargetId: string,
  newTargetId: string
): boolean {
  let changed = false
  for (const lease of state.sshRemotePtyLeases ?? []) {
    if (lease.targetId === oldTargetId) {
      lease.targetId = newTargetId
      changed = true
    }
  }
  const recoveries = state.sshPtyConsumerRecoveries ?? []
  const retainedRecoveries = recoveries.filter((record) => record.targetId !== oldTargetId)
  if (retainedRecoveries.length !== recoveries.length) {
    state.sshPtyConsumerRecoveries = retainedRecoveries
    protectedSecrets.removeRetainedBlob(sshPtyOwnerLeaseSecretSlot(oldTargetId))
    changed = true
  }
  return changed
}

/** Drops an old host's setup when its project already has one on the new host. */
function reassignProjectHostSetups(
  state: PersistedState,
  oldHostId: ExecutionHostId,
  newHostId: ExecutionHostId
): boolean {
  let changed = false
  const keptSetups: ProjectHostSetup[] = []
  for (const setup of state.projectHostSetups) {
    if (setup.hostId !== oldHostId) {
      keptSetups.push(setup)
      continue
    }
    changed = true
    const duplicate = state.projectHostSetups.some(
      (entry) =>
        entry !== setup && entry.projectId === setup.projectId && entry.hostId === newHostId
    )
    if (!duplicate) {
      setup.hostId = newHostId
      setup.updatedAt = Date.now()
      keptSetups.push(setup)
    }
  }
  if (changed) {
    state.projectHostSetups = keptSetups
  }
  return changed
}

/** Reassign removed-target carriers to the replacement target so workspaces can reattach. */
export function reassignSshTargetId(
  operations: SshTargetReassignmentOperations,
  oldTargetId: string,
  newTargetId: string
): string[] {
  if (oldTargetId === newTargetId) {
    return []
  }
  const { state } = operations
  const oldHostId = toSshExecutionHostId(oldTargetId)
  const newHostId = toSshExecutionHostId(newTargetId)
  const move: TargetMove = { oldTargetId, newTargetId, oldHostId, newHostId }
  const repoIds = reassignRepos(state, move)
  // Every step must run, in this order; stale carrier IDs otherwise cause SSH target not found on later use.
  const carriersChanged = [
    reassignWorktreeMetadata(state, oldHostId, newHostId),
    reassignWorkspaceSessions(state, move),
    migrateUiHostScopeSshTargetId(state.ui, oldTargetId, newTargetId),
    migrateRetirementNamespaces(state, oldTargetId, newTargetId),
    reassignFolderWorkspacesAndAutomations(state, oldTargetId, newTargetId),
    migrateAutomationHostFilterSshTargetId(state.ui, oldTargetId, newTargetId),
    reassignPtyLeases(operations, oldTargetId, newTargetId)
  ].includes(true)
  const setupsChanged = reassignProjectHostSetups(state, oldHostId, newHostId)
  // Only repo/setup edits affect host-setup compatibility.
  if (repoIds.length > 0 || setupsChanged) {
    operations.syncProjectHostSetupCompatibilityState()
  }
  if (repoIds.length > 0 || carriersChanged || setupsChanged) {
    // Publish new array identities so cached lists see the in-place ownership rewrites.
    state.repos = [...state.repos]
    state.automations = [...(state.automations ?? [])]
    state.automationRuns = [...(state.automationRuns ?? [])]
    operations.scheduleSave()
  }
  return repoIds
}
