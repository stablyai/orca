import type { WebContents } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS } from '#shared/backend/backend-worktree-ipc-channels'
import type { Store } from '../../persistence/loading-store/store'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceAnalyzeResult,
  WorkspaceSpaceScanProgress,
  WorkspaceSpaceWorktreeMeasurement
} from '#shared/workspace-disk-space/workspace-space-types'
import { analyzeWorkspaceSpace } from '../../workspaces/space-analysis/workspace-space-analysis'
import { retryHeavyWorkers } from '../../utility-worker-host/heavy-worker-spawn'
import { WorkspaceSpaceScanCancelledError } from '../../workspaces/space-analysis/workspace-space-scan-control'
import {
  beginWorkspaceSpaceSnapshotScan,
  excludeWorkspaceSpaceRowsPrunedDuringScan,
  persistWorkspaceSpaceAnalysisSnapshot,
  readWorkspaceSpaceAnalysisSnapshot
} from '../../workspaces/space-analysis/workspace-space-analysis-snapshot'

const PROGRESS_EMIT_INTERVAL_MS = 100

type WorkspaceSpaceIpcRegistrar = IpcHandleRegistrar & {
  removeHandler?: (channel: string) => void
}

type InFlightWorkspaceSpaceScan = {
  scanId: string
  controller: AbortController
  progress: WorkspaceSpaceScanProgress
  subscribers: Map<number, WebContents>
  promise: Promise<WorkspaceSpaceAnalyzeResult>
}

export function registerWorkspaceSpaceHandlers(
  store: Store,
  ipc: WorkspaceSpaceIpcRegistrar
): () => void {
  const snapshotDirectory = store.getProfileStorageDirectory()
  let inFlightScan: InFlightWorkspaceSpaceScan | null = null
  for (const channel of WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS) {
    ipc.removeHandler?.(channel)
  }
  ipc.handle('workspaceSpace:analyze', async (event): Promise<WorkspaceSpaceAnalyzeResult> => {
    if (!inFlightScan) {
      // A scan is always a user's click, so it is also the retry after repeated worker crashes.
      retryHeavyWorkers()
      const controller = new AbortController()
      const scanId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      const initialProgress: WorkspaceSpaceScanProgress = {
        scanId,
        state: 'running',
        startedAt: Date.now(),
        updatedAt: Date.now(),
        totalRepoCount: 0,
        scannedRepoCount: 0,
        totalWorktreeCount: 0,
        scannedWorktreeCount: 0,
        currentRepoDisplayName: null,
        currentWorktreeDisplayName: null
      }
      let lastProgressSentAt = 0
      let pendingMeasurements: WorkspaceSpaceWorktreeMeasurement[] = []
      const sendProgress = (progress: WorkspaceSpaceScanProgress): void => {
        if (progress.completedMeasurements?.length) {
          pendingMeasurements.push(...progress.completedMeasurements)
        }
        // Throttle per-worktree progress to avoid repainting the full Space page for every row.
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
        for (const [id, sender] of scan.subscribers) {
          if (sender.isDestroyed()) {
            scan.subscribers.delete(id)
          }
        }
        if (scan.subscribers.size === 0) {
          return
        }
        const completedMeasurements = pendingMeasurements
        pendingMeasurements = []
        const payload = {
          ...progress,
          ...(completedMeasurements.length > 0 ? { completedMeasurements } : {})
        }
        for (const sender of scan.subscribers.values()) {
          sender.send('workspaceSpace:progress', payload)
        }
      }
      // Concurrent fleet requests share expensive disk traversal.
      const scan: InFlightWorkspaceSpaceScan = {
        scanId,
        controller,
        progress: initialProgress,
        subscribers: new Map([[event.sender.id, event.sender]]),
        promise: Promise.resolve(null as never)
      }
      inFlightScan = scan
      const endSnapshotScan = beginWorkspaceSpaceSnapshotScan(snapshotDirectory)
      let handedOffSnapshotScan = false
      scan.promise = analyzeWorkspaceSpace(store, {
        scanId,
        signal: controller.signal,
        onProgress: (progress) => {
          scan.progress = progress
          sendProgress(progress)
        }
      })
        .then((analysis): WorkspaceSpaceAnalyzeResult => {
          const prunedAnalysis = excludeWorkspaceSpaceRowsPrunedDuringScan(
            snapshotDirectory,
            analysis
          )
          // Persist cold-analysis results without delaying or failing the reply.
          handedOffSnapshotScan = true
          void persistWorkspaceSpaceAnalysisSnapshot(snapshotDirectory, prunedAnalysis).finally(
            endSnapshotScan
          )
          return { ok: true, analysis: prunedAnalysis }
        })
        .catch((error: unknown): WorkspaceSpaceAnalyzeResult => {
          if (error instanceof WorkspaceSpaceScanCancelledError) {
            return { ok: false, cancelled: true }
          }
          throw error
        })
        .finally(() => {
          if (!handedOffSnapshotScan) {
            endSnapshotScan()
          }
          if (inFlightScan === scan) {
            inFlightScan = null
          }
        })
    } else if (!event.sender.isDestroyed()) {
      inFlightScan.subscribers.set(event.sender.id, event.sender)
      const { completedMeasurements: _completedMeasurements, ...snapshot } = inFlightScan.progress
      event.sender.send('workspaceSpace:progress', snapshot)
    }
    return inFlightScan.promise
  })

  ipc.handle('workspaceSpace:getCachedAnalysis', (): Promise<WorkspaceSpaceAnalysis | null> =>
    readWorkspaceSpaceAnalysisSnapshot(snapshotDirectory)
  )

  ipc.handle('workspaceSpace:cancel', async (): Promise<boolean> => {
    if (!inFlightScan || inFlightScan.controller.signal.aborted) {
      return false
    }
    inFlightScan.controller.abort()
    inFlightScan.progress = {
      ...inFlightScan.progress,
      state: 'cancelling',
      updatedAt: Date.now()
    }
    return true
  })

  return () => {
    if (inFlightScan && !inFlightScan.controller.signal.aborted) {
      inFlightScan.controller.abort()
    }
    inFlightScan = null
    for (const channel of WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS) {
      ipc.removeHandler?.(channel)
    }
  }
}
