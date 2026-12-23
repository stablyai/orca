import type { CodexSessionBridgeIncrementalOptions } from '../rollouts/codex-session-file-listing'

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
  failedHealAuditRecords: number
}

export type CodexSessionBackfillPaths = {
  managedSessionsRoot: string
  systemSessionsRoot: string
  auditLogPath: string
  markerPath: string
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
}

export type CodexSessionBackfillDate = readonly [year: string, month: string, day: string]

export type CodexSessionBackfillScanProgress = {
  recentDates: CodexSessionBackfillDate[]
  cursor?: readonly string[]
  truncated: boolean
}

export function createBackfillSummary(stopped: boolean): CodexSessionBackfillSummary {
  return {
    stopped,
    scannedFiles: 0,
    linkedFiles: 0,
    copiedFiles: 0,
    skippedExistingFiles: 0,
    skippedArchivedFiles: 0,
    skippedUnexpectedFiles: 0,
    skippedSymlinkFiles: 0,
    skippedUnsupportedFilesystemFiles: 0,
    failedDirectories: 0,
    failedFiles: 0,
    failedHealAuditRecords: 0
  }
}

export type CodexSessionBackfillBaseline = {
  hasBaseline: boolean
  scanFrom?: CodexSessionBackfillDate
  scanCursor?: readonly string[]
  scanCursorFrom?: CodexSessionBackfillDate
  scanCheckpoint?: CodexSessionBackfillDate
  /** Owes one walk over all dates for `.jsonl.zst` rollouts a v3/v4 walk skipped. */
  compressedRolloutWalkOwed: boolean
  needsScan: boolean
  /** Legacy pending dates remain inclusive lower bounds. */
  pendingScanDates: readonly CodexSessionBackfillDate[]
}

export type CodexSessionBackfillMarkerRecord = {
  raw: Record<string, unknown>
  systemSessionsRoot: string
  hasBaseline: boolean
  pendingScanDates: CodexSessionBackfillDate[]
  needsFullScan: boolean
  fullScanReplayRequired: boolean
  compressedRolloutWalkOwed: boolean
  launchActive: boolean
  scanFrom?: CodexSessionBackfillDate
  scanCursor?: readonly string[]
  scanCursorFrom?: CodexSessionBackfillDate
  scanCheckpoint?: CodexSessionBackfillDate
  baselineScannedFiles: number | undefined
}
