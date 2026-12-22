import {
  isCodexSessionBackfillDate,
  parseCodexSessionBackfillDates
} from './codex-session-backfill-scan-dates'
import type { CodexSessionBackfillMarkerRecord } from './codex-session-backfill-types'

export const CODEX_SESSION_BACKFILL_MARKER_VERSION = 5
// v3 certified a full walk; accept it as a baseline to avoid rescanning after upgrade.
const MARKER_BASELINE_VERSIONS: ReadonlySet<number> = new Set([3, 4, 5])

export function parseCodexSessionBackfillMarkerRecord(
  text: string
): CodexSessionBackfillMarkerRecord | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const marker: {
      version?: unknown
      systemSessionsRoot?: unknown
      coverage?: unknown
      pendingScanDates?: unknown
      needsFullScan?: unknown
      fullScanReplayRequired?: unknown
      compressedRolloutWalkOwed?: unknown
      scanFrom?: unknown
      scanCheckpoint?: unknown
      scanCursorFrom?: unknown
      scanCursor?: unknown
      launchActive?: unknown
      baselineScannedFiles?: unknown
      summary?: { scannedFiles?: unknown }
    } = parsed
    if (
      typeof marker.version !== 'number' ||
      !MARKER_BASELINE_VERSIONS.has(marker.version) ||
      typeof marker.systemSessionsRoot !== 'string'
    ) {
      return null
    }
    const baselineScannedFiles = marker.baselineScannedFiles ?? marker.summary?.scannedFiles
    // v3/v4 walks skipped `.jsonl.zst` rollouts: keep their baseline, owe one walk from the top.
    const legacyWalk = marker.version < CODEX_SESSION_BACKFILL_MARKER_VERSION
    return {
      raw: parsed as Record<string, unknown>,
      systemSessionsRoot: marker.systemSessionsRoot,
      // v3 has an implicit full-history baseline.
      hasBaseline: marker.version === 3 || marker.coverage === 'full',
      pendingScanDates: parseCodexSessionBackfillDates(marker.pendingScanDates),
      needsFullScan: marker.needsFullScan === true,
      fullScanReplayRequired: marker.fullScanReplayRequired === true,
      compressedRolloutWalkOwed: legacyWalk || marker.compressedRolloutWalkOwed === true,
      launchActive: marker.launchActive === true,
      scanFrom: isCodexSessionBackfillDate(marker.scanFrom) ? marker.scanFrom : undefined,
      scanCursorFrom:
        !legacyWalk && isCodexSessionBackfillDate(marker.scanCursorFrom)
          ? marker.scanCursorFrom
          : undefined,
      scanCheckpoint:
        !legacyWalk && isCodexSessionBackfillDate(marker.scanCheckpoint)
          ? marker.scanCheckpoint
          : undefined,
      scanCursor:
        !legacyWalk &&
        Array.isArray(marker.scanCursor) &&
        marker.scanCursor.length <= 3 &&
        marker.scanCursor.every(
          (part, index) =>
            typeof part === 'string' && (index === 0 ? /^\d{4}$/ : /^\d{2}$/).test(part)
        )
          ? marker.scanCursor
          : undefined,
      baselineScannedFiles:
        typeof baselineScannedFiles === 'number' ? baselineScannedFiles : undefined
    }
  } catch {
    return null
  }
}
