import { clearPaneCacheState } from '#shared/agent-hook-listener/listener-state'
import { isLocalHookConnectionId } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { AgentStatusObservationSequencer } from '#shared/agent-status/contracts/agent-status-observation'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  type ExecutionHostScope,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { StatusRowRemoval } from '../rows/status-row-removal'
import type { StatusSubscribers } from '../rows/status-subscribers'
import type { LaunchAuthority } from './launch-authority'
import type { PaneStatusGate } from './pane-status-gate'
import type { PaneStatusTeardown } from './pane-status-teardown'

/** Clears the status of every pane a removed worktree owned. */
export class WorktreeStatusTeardown {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      launchAuthority: LaunchAuthority
      paneGate: Pick<PaneStatusGate, 'fenceToRetainedLaunch'>
      observations: Pick<AgentStatusObservationSequencer, 'forget'>
      removal: Pick<StatusRowRemoval, 'delete'>
      teardown: Pick<PaneStatusTeardown, 'retire'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      subscribers: Pick<StatusSubscribers, 'emitPaneCleared'>
    }
  ) {}

  drop(worktreeId: string, host?: ExecutionHostScope): void {
    const parsed = host === ALL_EXECUTION_HOSTS_SCOPE ? null : parseExecutionHostId(host ?? 'local')
    // Runtime hosts own separate status stores.
    if (host !== ALL_EXECUTION_HOSTS_SCOPE && (!parsed || parsed.kind === 'runtime')) {
      return
    }
    const ownedByRemoved = (claim: { connectionId: string | null; worktreeId?: string }): boolean =>
      worktreeIdsEqual(physicalWorkspaceOf(claim.worktreeId ?? ''), worktreeId) &&
      (!parsed ||
        (parsed.kind === 'ssh'
          ? claim.connectionId === parsed.targetId
          : isLocalHookConnectionId(claim.connectionId)))
    this.parts.launchAuthority.revokeRestoredWhere(ownedByRemoved)
    const paneKeys = new Set<string>()
    for (const claim of [
      ...[...this.parts.rows.entries()].map(([, row]) => row),
      ...this.parts.launchAuthority.commitments.values()
    ]) {
      if (ownedByRemoved(claim)) {
        paneKeys.add(claim.paneKey)
      }
    }
    for (const paneKey of paneKeys) {
      const row = this.parts.rows.get(paneKey)
      const commitment = this.parts.launchAuthority.commitments.get(paneKey)
      if (row && ownedByRemoved(row) && commitment && !ownedByRemoved(commitment)) {
        // A tokenless repaint cannot prove a foreign launch exited; retain it behind its token fence.
        const observation = this.parts.launchAuthority.observationOf(paneKey)
        const deleted = this.parts.removal.delete(paneKey, { preserveAuthority: true })
        clearPaneCacheState(this.parts.rows.state, paneKey)
        if (observation && !ownedByRemoved(observation)) {
          this.parts.launchAuthority.keepObservation(observation, paneKey)
        }
        this.parts.paneGate.fenceToRetainedLaunch(paneKey, commitment.launchTokenHash)
        this.parts.observations.forget(paneKey)
        this.parts.commits.commit(deleted, undefined)
        this.parts.persistence.schedule()
        this.parts.subscribers.emitPaneCleared({ paneKey })
        continue
      }
      const occupant = row ?? commitment
      if (occupant && !ownedByRemoved(occupant)) {
        if (commitment && ownedByRemoved(commitment)) {
          this.parts.launchAuthority.forgetCommitment(paneKey)
          this.parts.persistence.schedule()
        }
        const observation = this.parts.launchAuthority.observationOf(paneKey)
        if (observation && ownedByRemoved(observation)) {
          this.parts.launchAuthority.forgetObservation(paneKey)
        }
        continue
      }
      // Fence the pane; another host may still own the same tab ID.
      this.parts.teardown.retire(paneKey)
      if (row) {
        this.parts.subscribers.emitPaneCleared({ paneKey })
      }
    }
  }
}
