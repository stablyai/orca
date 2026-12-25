import { randomUUID } from 'node:crypto'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceScanProgress,
  WorkspaceSpaceWorktreeMeasurement
} from '../../../../../shared/workspace-disk-space/workspace-space-types'
import { retryHeavyWorkers } from '../../../../utility-worker-host/heavy-worker-spawn'
import { analyzeWorkspaceSpace } from '../../../../workspaces/space-analysis/workspace-space-analysis'
import {
  beginWorkspaceSpaceSnapshotScan,
  excludeWorkspaceSpaceRowsPrunedDuringScan,
  persistWorkspaceSpaceAnalysisSnapshot
} from '../../../../workspaces/space-analysis/workspace-space-analysis-snapshot'
import { WorkspaceSpaceScanCancelledError } from '../../../../workspaces/space-analysis/workspace-space-scan-control'
import type { RpcContext } from '../../core'

const REPLAY_MEASUREMENT_BATCH_SIZE = 256

export type SharedScanProgressCallback = (
  progress: WorkspaceSpaceScanProgress,
  options?: { immediate?: boolean }
) => void

type ScanWaiter = {
  onProgress?: SharedScanProgressCallback
}

type SharedHostScan = {
  controller: AbortController
  waiters: Set<ScanWaiter>
  latestProgress: WorkspaceSpaceScanProgress | null
  completedMeasurements: WorkspaceSpaceWorktreeMeasurement[]
  settled: boolean
  promise: Promise<WorkspaceSpaceAnalysis>
}

const sharedHostScanByRuntime = new WeakMap<object, SharedHostScan>()

function getOrStartSharedHostScan(
  ctx: RpcContext,
  initialWaiter: ScanWaiter
): {
  shared: SharedHostScan
  joinedExisting: boolean
} {
  const existing = sharedHostScanByRuntime.get(ctx.runtime)
  if (existing && !existing.settled && !existing.controller.signal.aborted) {
    existing.waiters.add(initialWaiter)
    return { shared: existing, joinedExisting: true }
  }
  const store = ctx.runtime.requireStore()
  const snapshotDirectory = store.getProfileStorageDirectory?.()
  const endSnapshotScan = beginWorkspaceSpaceSnapshotScan(snapshotDirectory, {
    hostOwnedOnly: true
  })
  const controller = new AbortController()
  const waiters = new Set<ScanWaiter>([initialWaiter])
  const completedMeasurements: WorkspaceSpaceWorktreeMeasurement[] = []
  let latestProgress: WorkspaceSpaceScanProgress | null = null
  let handedOffSnapshotScan = false
  let sharedRef: SharedHostScan | null = null
  retryHeavyWorkers()

  const promise = analyzeWorkspaceSpace(store, {
    scanId: randomUUID(),
    hostOwnedOnly: true,
    signal: controller.signal,
    onProgress: (progress) => {
      latestProgress = progress
      if (sharedRef) {
        sharedRef.latestProgress = progress
      }
      if (progress.completedMeasurements?.length) {
        completedMeasurements.push(...progress.completedMeasurements)
      }
      for (const waiter of waiters) {
        waiter.onProgress?.(progress)
      }
    }
  })
    .then((analysis) => {
      if (controller.signal.aborted) {
        throw new WorkspaceSpaceScanCancelledError()
      }
      const filtered = snapshotDirectory
        ? excludeWorkspaceSpaceRowsPrunedDuringScan(snapshotDirectory, analysis, {
            hostOwnedOnly: true
          })
        : analysis
      if (snapshotDirectory) {
        handedOffSnapshotScan = true
        void persistWorkspaceSpaceAnalysisSnapshot(snapshotDirectory, filtered, {
          hostOwnedOnly: true
        }).finally(endSnapshotScan)
      }
      return filtered
    })
    .finally(() => {
      if (sharedRef) {
        sharedRef.settled = true
      }
      if (!handedOffSnapshotScan) {
        endSnapshotScan()
      }
      if (sharedRef && sharedHostScanByRuntime.get(ctx.runtime) === sharedRef) {
        sharedHostScanByRuntime.delete(ctx.runtime)
      }
    })
  // Prevent unhandled rejection if every caller detaches before the shared scan settles.
  void promise.catch(() => {})
  const shared: SharedHostScan = {
    controller,
    waiters,
    latestProgress,
    completedMeasurements,
    settled: false,
    promise
  }
  sharedRef = shared
  sharedHostScanByRuntime.set(ctx.runtime, shared)
  return { shared, joinedExisting: false }
}

/** Joins or starts the runtime's single host-owned Space scan with independent per-caller cancellation. */
export async function runSharedHostWorkspaceSpaceScan(
  ctx: RpcContext,
  signal: AbortSignal,
  onProgress?: SharedScanProgressCallback
): Promise<WorkspaceSpaceAnalysis> {
  if (signal.aborted) {
    throw new WorkspaceSpaceScanCancelledError()
  }
  const waiter: ScanWaiter = { onProgress }
  const { shared, joinedExisting } = getOrStartSharedHostScan(ctx, waiter)
  if (joinedExisting && shared.latestProgress && onProgress) {
    const { completedMeasurements: _ignored, ...snapshot } = shared.latestProgress
    if (shared.completedMeasurements.length === 0) {
      onProgress(snapshot, { immediate: true })
    } else {
      for (
        let offset = 0;
        offset < shared.completedMeasurements.length;
        offset += REPLAY_MEASUREMENT_BATCH_SIZE
      ) {
        onProgress(
          {
            ...snapshot,
            completedMeasurements: shared.completedMeasurements.slice(
              offset,
              offset + REPLAY_MEASUREMENT_BATCH_SIZE
            )
          },
          { immediate: true }
        )
      }
    }
  }

  let onCallerAbort: (() => void) | null = null
  const callerAborted = new Promise<never>((_resolve, reject) => {
    onCallerAbort = () => {
      shared.waiters.delete(waiter)
      if (!shared.settled && shared.waiters.size === 0) {
        shared.controller.abort()
      }
      reject(new WorkspaceSpaceScanCancelledError())
    }
    signal.addEventListener('abort', onCallerAbort, { once: true })
  })

  try {
    return await Promise.race([shared.promise, callerAborted])
  } finally {
    if (onCallerAbort) {
      signal.removeEventListener('abort', onCallerAbort)
    }
    shared.waiters.delete(waiter)
    if (!shared.settled && shared.waiters.size === 0 && !shared.controller.signal.aborted) {
      shared.controller.abort()
    }
  }
}
