import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { retryFailedWorktreeRemoval } from '../worktree-background-removal'
import { interruptedLocalWorktreeRemovalJob } from '../../../runtime/workspaces/removal/runtime-interrupted-local-worktree-removal'
import { invalidateAuthorizedRootsCacheForRepo } from '../../authorized-roots/registered-worktree-roots-scoped-invalidation'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import type { WorktreeRemovalRecord } from '../worktree-removal-records'
import {
  preserveBranchHeadFallback,
  rememberPreservedBranchCleanupTarget
} from './preserved-branch-cleanup'
import {
  removeDeletedCheckoutMetadataAndTransientState,
  stopPtysForDestructiveWorktreeRemoval
} from './worktree-removal-ownership'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'

/** Retry recorded leftovers after Git deregistration, retaining IPC bookkeeping; return undefined if none exist. */
export function retryFailedLocalWorktreeRemoval(
  context: WorktreeRemovalContext,
  args: RemoveWorktreeArgs,
  removalHostId: ExecutionHostId
): Promise<RemoveWorktreeResult> | undefined {
  const { store, runtime, options } = context
  const purgedIdentities = new Map<string, ReturnType<typeof worktreeHostIdentity>>()
  const jobFor = (record: WorktreeRemovalRecord) =>
    interruptedLocalWorktreeRemovalJob(record, {
      discardSubmoduleWork: args.force === true && args.allowUnverifiedPtyStop === true,
      store,
      acquireWatcherRemoval: (path) => runtime.parts.commands.acquireFileWatcherRemoval(path),
      closeWatchers: (path) => runtime.parts.commands.closeFileWatchersForRemoval(path),
      stopPtys: () =>
        stopPtysForDestructiveWorktreeRemoval(runtime, record.worktreeId, {
          allowUnverifiedStop: args.allowUnverifiedPtyStop
        }),
      preservedBranchCleanup: {
        preserveHead: preserveBranchHeadFallback,
        remember: (worktreeId, _hostId, result, fallbackHead, savedPushTargets) =>
          rememberPreservedBranchCleanupTarget(
            worktreeId,
            LOCAL_EXECUTION_HOST_ID,
            result,
            fallbackHead,
            savedPushTargets
          )
      },
      purge: ({ worktreeId, repoId }) => {
        // `removed` is heard after this drops the row, so its identity is read first.
        purgedIdentities.set(
          worktreeId,
          worktreeHostIdentity(store, worktreeId, LOCAL_EXECUTION_HOST_ID)
        )
        runtime.parts.workspaces.clearOptimisticReconcileToken(worktreeId)
        const trustDrop = removeDeletedCheckoutMetadataAndTransientState(
          { store, runtime },
          worktreeId,
          LOCAL_EXECUTION_HOST_ID,
          args.snapshotPruneBatchId
        )
        invalidateAuthorizedRootsCacheForRepo(store, repoId)
        return trustDrop
      },
      onRemoved: ({ worktreeId, worktreePath }) => {
        const identity = purgedIdentities.get(worktreeId)
        purgedIdentities.delete(worktreeId)
        options?.onWorktreeLifecycle?.({
          kind: 'removed',
          worktreeId,
          path: worktreePath,
          ...identity
        })
      },
      publish: (repoId) => runtime.parts.workspaceRemoval.publishWorktreeRemovalChange(repoId)
    })
  return retryFailedWorktreeRemoval(args.worktreeId, removalHostId, jobFor, args.force)
}
