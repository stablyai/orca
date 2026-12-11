import { OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree } from '../../terminal/launch/terminal-workspace-scope'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  WorktreeLineageInput,
  WorktreeLineageResolution
} from './runtime-worktree-lineage-resolution'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { resolveNestedWorkerMaxDepth } from '../../../../shared/orchestration/workers/nested-worker-depth'
import {
  resolveWorkerCapacityLimits,
  withWorkerCapacityLimit,
  type WorkerCapacityLimits
} from '../../../../shared/orchestration/workers/worker-capacity'
import type { RuntimeWorktreeLineageController } from './runtime-worktree-lineage-controller'
import type {
  CrossStoreWorkspaceLineage,
  WorkspaceLineage,
  WorktreeLineage
} from '../../../../shared/worktree/lineage-types'
import type { WorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Repo } from '../../../../shared/repository/repo-types'
export abstract class RuntimeWorktreeLineageOperations extends OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree {
  /** `childRepo` scopes the parent to the new worktree's execution host (#12757). */
  resolveLineageForWorktreeCreate(
    input?: WorktreeLineageInput,
    childRepo?: Repo
  ): Promise<WorktreeLineageResolution> {
    return this.worktreeLineage.resolveCreate(
      input,
      childRepo ? getRepoExecutionHostId(childRepo) : undefined
    )
  }

  protected getOrchestrationDbIfAvailable(): OrchestrationDb | null {
    return this._orchestrationDb
  }

  getNestedWorkerMaxDepth(): number {
    return resolveNestedWorkerMaxDepth({
      nestedWorkerMaxDepth: this.store?.getSettings?.()?.nestedWorkerMaxDepth
    })
  }

  /** This host's own worker limits; null when none is set. */
  getOrchestrationWorkerCapacity(): WorkerCapacityLimits | null {
    return resolveWorkerCapacityLimits(this.store?.getSettings?.()?.orchestrationWorkerCapacity)
  }

  /** Sets or, with `max` null, removes one limit; returns the limits now in force. */
  setOrchestrationWorkerCapacity(change: {
    repoId?: string
    max: number | null
  }): WorkerCapacityLimits | null {
    if (!this.store?.updateSettings) {
      throw new Error('This Orca has no settings store to keep a worker limit in.')
    }
    const next = withWorkerCapacityLimit(
      this.store.getSettings?.()?.orchestrationWorkerCapacity,
      change
    )
    this.store.updateSettings({ orchestrationWorkerCapacity: next }, { notifyListeners: true })
    return resolveWorkerCapacityLimits(next)
  }

  listWorktreeLineage(): Promise<Record<string, WorktreeLineage>> {
    return this.worktreeLineage.listWorktreeLineage()
  }

  listWorkspaceLineage(): Promise<Record<WorkspaceKey, WorkspaceLineage>> {
    return this.worktreeLineage.listWorkspaceLineage()
  }

  listCrossStoreLineage(): Record<WorkspaceKey, CrossStoreWorkspaceLineage> {
    return this.store?.getAllCrossStoreWorkspaceLineage?.() ?? {}
  }

  resolveCallerParentForAnotherStore(
    ...args: Parameters<RuntimeWorktreeLineageController['resolveCallerParentForAnotherStore']>
  ): ReturnType<RuntimeWorktreeLineageController['resolveCallerParentForAnotherStore']> {
    return this.worktreeLineage.resolveCallerParentForAnotherStore(...args)
  }

  /** This store's installationId; cross-store records name their parent's store by it. */
  readStoreInstallationId(): Promise<string | undefined> {
    return this.worktreeLineage.readStoreInstallationId()
  }

  /** Durable bot ownership of an actor running in `workspaceId`, for paired-server creates. */
  resolveActorBotOwner(
    workspaceId: string,
    callerAgentSessionId?: string
  ): ReturnType<RuntimeWorktreeLineageController['resolveActorBotOwner']> {
    return this.worktreeLineage.resolveActorBotOwner(workspaceId, callerAgentSessionId)
  }
}
