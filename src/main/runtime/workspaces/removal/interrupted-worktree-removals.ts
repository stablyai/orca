import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  resumeInterruptedWorktreeRemovals,
  retryFailedWorktreeRemoval
} from '../../../workspaces/removal/worktree-background-removal'
import { retryFailedRemovalUnlessRegistered } from '../../../workspaces/removal/worktree-removal-leftover'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RemoveManagedWorktreeOptions } from '../catalog/runtime-worktree-selection'
import type { RuntimeWorktreeLifecycleEvent } from '../lifecycle/worktree-lifecycle-event'
import { interruptedRemovalStoppedDistro } from './interrupted-removal-stopped-distro'
import type { InterruptedWorktreeRemovalHost } from './interrupted-worktree-removal-host'
import { interruptedLocalWorktreeRemovalJob } from './runtime-interrupted-local-worktree-removal'
import { assertStoredWorktreeCompanionsClean } from '../task-folder/project-worktree-companion-cleanup'

type InterruptedWorktreeRemovalsHost = {
  getStore(): RuntimeStore | null
  endUnsharedTeammateWorkspaces(opts: { inventory: boolean }): Promise<void>
  stopPtys(
    worktreeId: string,
    options: { allowUnverifiedStop: boolean; beforeCallerStop?: () => Promise<void> }
  ): Promise<void>
  /** The watcher gates and branch cleanup each finished job goes through. */
  getJobPorts(): Pick<
    InterruptedWorktreeRemovalHost,
    'acquireWatcherRemoval' | 'closeWatchers' | 'preservedBranchCleanup'
  >
  purge(
    store: RuntimeStore,
    worktreeId: string,
    repoId: string,
    hostId: ExecutionHostId
  ): Promise<void>
  emitWorktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): void
  publish(repoId: string): void
}

/** Finishes local worktree removals that a quit or a failure left halfway. */
export class InterruptedWorktreeRemovals {
  constructor(private readonly host: InterruptedWorktreeRemovalsHost) {}

  finishAll(): void {
    const store = this.host.getStore()
    if (!store) {
      return
    }
    resumeInterruptedWorktreeRemovals(
      (record) => interruptedLocalWorktreeRemovalJob(record, this.jobHost(store), 'startup'),
      (record) => interruptedRemovalStoppedDistro(store, record)
    )
    // A teammate's own workspace whose share went while Orca was off ends now, as its removal would.
    void this.host.endUnsharedTeammateWorkspaces({ inventory: true }).catch((error: unknown) => {
      console.warn("[team-share] could not end a removed teammate's workspaces", error)
    })
  }

  /** Failed intent schedules a retry; current Git/filesystem proof still controls every deletion. */
  async retry(
    route: { kind: string },
    target: { id: string; path: string },
    registeredWorktrees: readonly GitWorktreeInfo[],
    options: RemoveManagedWorktreeOptions,
    localOptions: LocalProjectWorktreeGitOptions
  ): Promise<boolean> {
    const store = this.host.getStore()
    if (route.kind !== 'local' || !store) {
      return false
    }
    const hostId = parseExecutionHostId(options.hostId)?.id
    const allowUnverifiedPtyStop = options.allowUnverifiedPtyStop === true
    const { beforeCallerStop, keepCompanionChanges } = options
    // A retry removes the other repositories too, so a phone's needs the same check.
    const beforeRetry = keepCompanionChanges
      ? async () => {
          await assertStoredWorktreeCompanionsClean(
            store,
            target.id,
            target.path,
            options.force,
            hostId ?? LOCAL_EXECUTION_HOST_ID,
            allowUnverifiedPtyStop,
            { checkForcedChanges: true }
          )
          await options.beforePtyStop?.()
        }
      : options.beforePtyStop
    return retryFailedRemovalUnlessRegistered(
      target.id,
      target.path,
      registeredWorktrees,
      localOptions,
      () =>
        retryFailedWorktreeRemoval(
          target.id,
          hostId,
          (record) =>
            interruptedLocalWorktreeRemovalJob(record, {
              ...this.jobHost(store),
              discardSubmoduleWork: options.force === true && allowUnverifiedPtyStop,
              stopPtys: () =>
                this.host.stopPtys(record.worktreeId, {
                  allowUnverifiedStop: allowUnverifiedPtyStop,
                  // A retry still stops terminals; a caller inside the target hears it first.
                  ...(beforeCallerStop ? { beforeCallerStop: () => beforeCallerStop() } : {})
                })
            }),
          options.force,
          options.deleteBranch,
          keepCompanionChanges
        ),
      options.force,
      beforeRetry
    )
  }

  private jobHost(store: RuntimeStore): InterruptedWorktreeRemovalHost {
    // `removed` is heard after the purge drops the row, so its identity is read first.
    const purgedIdentities = new Map<string, ReturnType<typeof worktreeHostIdentity>>()
    return {
      store,
      ...this.host.getJobPorts(),
      purge: ({ worktreeId, repoId }) => {
        purgedIdentities.set(
          worktreeId,
          worktreeHostIdentity(store, worktreeId, LOCAL_EXECUTION_HOST_ID)
        )
        return this.host.purge(store, worktreeId, repoId, LOCAL_EXECUTION_HOST_ID)
      },
      onRemoved: ({ worktreeId, worktreePath }) => {
        const identity = purgedIdentities.get(worktreeId)
        purgedIdentities.delete(worktreeId)
        this.host.emitWorktreeLifecycle({
          kind: 'removed',
          worktreeId,
          path: worktreePath,
          ...identity
        })
      },
      publish: (repoId) => this.host.publish(repoId)
    }
  }
}
