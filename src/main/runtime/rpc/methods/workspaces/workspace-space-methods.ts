import { defineMethod, defineStreamingMethod } from '../../core'
import {
  cancelWorkspaceSpaceScan,
  runWorkspaceSpaceScan
} from '../../../../workspaces/space-analysis/workspace-space-scan-runner'
import { readWorkspaceSpaceAnalysisSnapshot } from '../../../../workspaces/space-analysis/workspace-space-analysis-snapshot'
import type { WorkspaceSpaceScanProgress } from '../../../../../shared/workspace-disk-space/workspace-space-types'

// Same-millisecond subscriptions must not evict each other's cleanup.
let progressSubscriptionSeq = 0

// Every web client connection streams this host's scan progress from one listener.
const progressListeners = new Set<(progress: WorkspaceSpaceScanProgress) => void>()

function publishProgress(progress: WorkspaceSpaceScanProgress): void {
  for (const listener of progressListeners) {
    listener(progress)
  }
}

/** The host that owns the repos scans them; web clients join desktop windows' in-flight scan. */
export const WORKSPACE_SPACE_METHODS = [
  defineMethod({
    name: 'workspaceSpace.analyze',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) =>
      runWorkspaceSpaceScan(runtime.requireStore(), publishProgress)
  }),
  defineMethod({
    name: 'workspaceSpace.cancel',
    permission: 'workspace',
    params: null,
    handler: () => ({ cancelled: cancelWorkspaceSpaceScan() })
  }),
  defineMethod({
    name: 'workspaceSpace.getCachedAnalysis',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) => {
      const snapshotDirectory = runtime.requireStore().getProfileStorageDirectory?.()
      return snapshotDirectory ? readWorkspaceSpaceAnalysisSnapshot(snapshotDirectory) : null
    }
  }),
  defineStreamingMethod({
    name: 'workspaceSpace.subscribeProgress',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime, connectionId, signal }, emit) => {
      if (signal?.aborted) {
        return
      }
      const listener = (progress: WorkspaceSpaceScanProgress): void => emit(progress)
      const stopped = Promise.withResolvers<void>()
      const subscriptionId = `workspace-space-progress:${connectionId ?? 'inproc'}:${++progressSubscriptionSeq}`
      const release = (): void => {
        progressListeners.delete(listener)
        signal?.removeEventListener('abort', handleAbort)
        stopped.resolve()
      }
      progressListeners.add(listener)
      // Key cleanup by socket plus sequence so concurrent subscriptions cannot evict each other.
      runtime.registerSubscriptionCleanup(subscriptionId, release, connectionId)
      function handleAbort(): void {
        runtime.cleanupSubscription(subscriptionId)
      }
      signal?.addEventListener('abort', handleAbort, { once: true })
      if (signal?.aborted) {
        runtime.cleanupSubscription(subscriptionId)
        return
      }
      await stopped.promise
    }
  })
]
