import type {
  WorkspaceSpaceAnalyzeResult,
  WorkspaceSpaceScanProgress,
  WorkspaceSpaceWorktreeMeasurement
} from '../../../shared/workspace-disk-space/workspace-space-types'
import { analyzeWorkspaceSpace } from './workspace-space-analysis'
import { retryHeavyWorkers } from '../../utility-worker-host/heavy-worker-spawn'
import { WorkspaceSpaceScanCancelledError } from './workspace-space-scan-control'
import { persistWorkspaceSpaceAnalysisSnapshot } from './workspace-space-analysis-snapshot'
import type { WorkspaceSpaceScanStore } from './workspace-space-repo-scan'

const PROGRESS_EMIT_INTERVAL_MS = 100

type WorkspaceSpaceProgressSubscriber = (progress: WorkspaceSpaceScanProgress) => void

type InFlightWorkspaceSpaceScan = {
  controller: AbortController
  promise: Promise<WorkspaceSpaceAnalyzeResult>
  subscribers: Set<WorkspaceSpaceProgressSubscriber>
}

// One scan per process: desktop windows and web clients join the same disk traversal.
let inFlightScan: InFlightWorkspaceSpaceScan | null = null

/**
 * Starts the process's scan or joins the in-flight one. The subscriber receives throttled
 * progress until the result settles, then is removed; a joiner sees only later progress.
 */
export function runWorkspaceSpaceScan(
  store: WorkspaceSpaceScanStore,
  onProgress: WorkspaceSpaceProgressSubscriber
): Promise<WorkspaceSpaceAnalyzeResult> {
  if (inFlightScan) {
    const joined = inFlightScan
    joined.subscribers.add(onProgress)
    return joined.promise.finally(() => {
      joined.subscribers.delete(onProgress)
    })
  }
  // A scan is always a user's click, so it is also the retry after repeated worker crashes.
  retryHeavyWorkers()
  const controller = new AbortController()
  const scanId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const snapshotDirectory = store.getProfileStorageDirectory?.()
  const subscribers = new Set<WorkspaceSpaceProgressSubscriber>([onProgress])
  let lastProgressSentAt = 0
  let pendingMeasurements: WorkspaceSpaceWorktreeMeasurement[] = []
  const scan: InFlightWorkspaceSpaceScan = {
    controller,
    subscribers,
    promise: Promise.resolve(null as never)
  }
  inFlightScan = scan
  scan.promise = analyzeWorkspaceSpace(store, {
    scanId,
    signal: controller.signal,
    onProgress: (progress) => {
      if (progress.completedMeasurements?.length) {
        pendingMeasurements.push(...progress.completedMeasurements)
      }
      // Throttle per-worktree progress to avoid repainting the Space page for every row.
      const now = Date.now()
      const isFirstProgress = lastProgressSentAt === 0
      const isTerminalProgress =
        progress.state !== 'running' ||
        (progress.totalWorktreeCount > 0 &&
          progress.scannedWorktreeCount >= progress.totalWorktreeCount)
      if (
        !isFirstProgress &&
        !isTerminalProgress &&
        now - lastProgressSentAt < PROGRESS_EMIT_INTERVAL_MS
      ) {
        return
      }
      lastProgressSentAt = now
      const completedMeasurements = pendingMeasurements
      pendingMeasurements = []
      for (const subscriber of subscribers) {
        subscriber({
          ...progress,
          ...(completedMeasurements.length > 0 ? { completedMeasurements } : {})
        })
      }
    }
  })
    .then((analysis): WorkspaceSpaceAnalyzeResult => {
      // Persist cold-analysis results without delaying or failing the reply.
      if (snapshotDirectory) {
        void persistWorkspaceSpaceAnalysisSnapshot(snapshotDirectory, analysis)
      }
      return { ok: true, analysis }
    })
    .catch((error: unknown): WorkspaceSpaceAnalyzeResult => {
      if (error instanceof WorkspaceSpaceScanCancelledError) {
        return { ok: false, cancelled: true }
      }
      throw error
    })
    .finally(() => {
      subscribers.clear()
      if (inFlightScan === scan) {
        inFlightScan = null
      }
    })
  return scan.promise
}

export function cancelWorkspaceSpaceScan(): boolean {
  if (!inFlightScan || inFlightScan.controller.signal.aborted) {
    return false
  }
  inFlightScan.controller.abort()
  return true
}
