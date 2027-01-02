import type {
  WorkspaceSpaceScanProgress,
  WorkspaceSpaceWorktreeMeasurement
} from '#shared/workspace-disk-space/workspace-space-types'

const PROGRESS_EMIT_INTERVAL_MS = 100

/**
 * Throttles per-worktree progress so the full Space page doesn't repaint for every row.
 * Measurements of a held-back or unsent update go out with the next one.
 */
export class WorkspaceSpaceProgressThrottle {
  private lastSentAt = 0
  private pendingMeasurements: WorkspaceSpaceWorktreeMeasurement[] = []

  /** Whether this update should go out now; the first and the last always do. */
  accept(progress: WorkspaceSpaceScanProgress, options?: { immediate?: boolean }): boolean {
    if (progress.completedMeasurements?.length) {
      this.pendingMeasurements.push(...progress.completedMeasurements)
    }
    const now = Date.now()
    const isFirstProgress = this.lastSentAt === 0
    const isTerminalProgress =
      options?.immediate === true ||
      progress.state !== 'running' ||
      (progress.totalWorktreeCount > 0 &&
        progress.scannedWorktreeCount >= progress.totalWorktreeCount)
    if (
      !isFirstProgress &&
      !isTerminalProgress &&
      now - this.lastSentAt < PROGRESS_EMIT_INTERVAL_MS
    ) {
      return false
    }
    this.lastSentAt = now
    return true
  }

  /** The update to send, with every measurement collected since the last one sent. */
  take(progress: WorkspaceSpaceScanProgress): WorkspaceSpaceScanProgress {
    const completedMeasurements = this.pendingMeasurements
    this.pendingMeasurements = []
    return {
      ...progress,
      ...(completedMeasurements.length > 0 ? { completedMeasurements } : {})
    }
  }
}
