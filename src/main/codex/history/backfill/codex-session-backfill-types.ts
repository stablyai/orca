import type { CodexSessionBridgeIncrementalOptions } from '../rollouts/codex-session-file-listing'
import type {
  CodexSessionIndexHealOptions,
  CodexSessionIndexHealSummary
} from '../index/codex-session-index-heal'

export type CodexSessionBackfillSummary = {
  scanTruncated?: boolean
  stopped: boolean
  scannedFiles: number
  linkedFiles: number
  copiedFiles: number
  skippedExistingFiles: number
  skippedArchivedFiles?: number
  skippedUnexpectedFiles: number
  skippedSymlinkFiles: number
  skippedUnsupportedFilesystemFiles: number
  failedDirectories: number
  failedFiles: number
  /** Legacy audit field removed with the unused audit modules in the follow-up cleanup PR. */
  failedHealAuditRecords: number
  healOutcome?: CodexSessionIndexHealSummary['outcome']
  healedThreads?: number
  missingHealThreads?: number
  failedHealThreads?: number
}

export type CodexSessionBackfillPaths = {
  managedSessionsRoot: string
  systemSessionsRoot: string
  markerPath: string
}

export type CodexSessionBackfillMarkerCommit = {
  coverage: 'full' | 'bounded'
  coveredScanDates: readonly CodexSessionBackfillDate[]
  progress: CodexSessionBackfillScanProgress
  resumed: boolean
  scanFrom?: CodexSessionBackfillDate
  retainPendingScanDates: boolean
}

export type CodexSessionBackfillOptions = CodexSessionBridgeIncrementalOptions & {
  /** Polled between file mutations, preserving progress on opt-out. */
  shouldStop?: () => boolean
  scanFrom?: CodexSessionBackfillDate
  scanCursor?: readonly string[]
  boundedScan?: boolean
  fullScanRequired?: boolean
  /** Scheduled launch passes still publish new rollouts when nothing is pending. */
  ignoreCompletionMarker?: boolean
  /** Keep dates pending while a live pane can still write into them. */
  retainPendingScanDates?: boolean
  /** Recheck scheduling after async writes, before certifying completion. */
  canWriteCompletionMarker?: () => boolean
  /** Worker mode: hand marker certification back to main so main remains the sole marker writer. */
  onMarkerCommitReady?: (commit: CodexSessionBackfillMarkerCommit) => void
  /** Heartbeat during long directory walks so worker inactivity timers stay alive. */
  onProgress?: () => void
  /** Collects published/existing target paths in memory for the inline heal step. */
  onHealCandidate?: (targetPath: string) => void
  healOptions?: CodexSessionIndexHealOptions
}

export type CodexSessionBackfillDate = readonly [year: string, month: string, day: string]

export type CodexSessionBackfillScanProgress = {
  recentDates: CodexSessionBackfillDate[]
  cursor?: readonly string[]
  truncated: boolean
}
