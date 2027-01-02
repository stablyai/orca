import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { publishSessionMarker } from '../codex-session-marker-publication'
import {
  CODEX_SESSION_BACKFILL_MARKER_VERSION,
  parseCodexSessionBackfillMarkerRecord
} from './codex-session-backfill-marker-record'
import {
  mergeCodexSessionBackfillDates,
  subtractCodexSessionBackfillDates
} from './codex-session-backfill-scan-dates'
import type {
  CodexSessionBackfillBaseline,
  CodexSessionBackfillMarkerRecord,
  CodexSessionBackfillDate,
  CodexSessionBackfillScanProgress,
  CodexSessionBackfillSummary
} from './codex-session-backfill-types'

let markerInvalidationGeneration = 0

export function captureCodexSessionBackfillMarkerGeneration(): number {
  return markerInvalidationGeneration
}

/** Certified history may still need bounded scans for pending dates. */
export async function readCodexSessionBackfillBaseline(
  markerPath: string,
  systemSessionsRoot: string
): Promise<CodexSessionBackfillBaseline | null> {
  return baselineForRoot(await readBackgroundMarker(markerPath), systemSessionsRoot)
}

function baselineForRoot(
  record: CodexSessionBackfillMarkerRecord | null,
  systemSessionsRoot: string
): CodexSessionBackfillBaseline | null {
  if (!record || !matchesTargetRoot(record, systemSessionsRoot)) {
    return null
  }
  // Previously empty sources may gain sessions and need another async scan.
  if (record.baselineScannedFiles === 0 && !record.scanCursor && !record.launchActive) {
    return null
  }
  return {
    hasBaseline: record.hasBaseline && !record.needsFullScan,
    pendingScanDates: record.pendingScanDates,
    scanFrom: record.scanFrom,
    scanCursor: record.scanCursor,
    scanCursorFrom: record.scanCursorFrom,
    scanCheckpoint: record.scanCheckpoint,
    compressedRolloutWalkOwed: record.compressedRolloutWalkOwed,
    needsScan:
      record.needsFullScan ||
      record.compressedRolloutWalkOwed ||
      record.launchActive ||
      record.pendingScanDates.length > 0 ||
      !!record.scanCursor
  }
}

export function hasCompletedCodexSessionBackfillMarker(
  markerPath: string,
  systemSessionsRoot: string
): boolean {
  return baselineForRoot(readMarkerRecord(markerPath), systemSessionsRoot)?.hasBaseline === true
}

type ScanPosition = Pick<
  CodexSessionBackfillMarkerRecord,
  'scanFrom' | 'scanCheckpoint' | 'scanCursor' | 'scanCursorFrom'
>

/** Where the next walk starts after this one. */
function nextScanPosition(
  current: CodexSessionBackfillMarkerRecord | null,
  walk: {
    progress: CodexSessionBackfillScanProgress
    resumed: boolean
    scanFrom?: CodexSessionBackfillDate
  }
): ScanPosition {
  const { cursor, recentDates, truncated } = walk.progress
  const recentDate = recentDates.at(-1)
  if (truncated) {
    return {
      scanFrom: current?.scanFrom,
      scanCheckpoint: current?.scanCheckpoint ?? recentDate,
      scanCursor: cursor,
      scanCursorFrom: walk.scanFrom
    }
  }
  return {
    scanFrom: walk.resumed ? current?.scanCheckpoint : (recentDate ?? current?.scanFrom),
    scanCursor: cursor
  }
}

export async function writeCodexSessionBackfillMarker(
  markerPath: string,
  systemSessionsRoot: string,
  summary: CodexSessionBackfillSummary,
  expectedGeneration: number,
  options: {
    canCommit: () => boolean
    /** Full coverage requires reaching the end of an unrestricted history traversal. */
    coverage: 'full' | 'bounded'
    coveredScanDates: readonly CodexSessionBackfillDate[]
    progress: CodexSessionBackfillScanProgress
    resumed: boolean
    scanFrom?: CodexSessionBackfillDate
    /** Live panes can still write into these dates, so keep them pending. */
    retainPendingScanDates?: boolean
  }
): Promise<boolean> {
  const snapshotGeneration = markerInvalidationGeneration
  const record = await readBackgroundMarker(markerPath)
  const current = record && matchesTargetRoot(record, systemSessionsRoot) ? record : null
  // A racing launch can write behind the walk; preserve its pending dates.
  const generationCurrent = expectedGeneration === snapshotGeneration
  // Failed launch persistence can remove the marker to force a full replay.
  if (!generationCurrent && !current) {
    return false
  }
  const walkedFullHistory = generationCurrent && options.coverage === 'full'
  const reachedEnd = generationCurrent && !options.progress.truncated
  const replayFullScan = walkedFullHistory && current?.fullScanReplayRequired === true
  const clearCovered = reachedEnd && options.retainPendingScanDates !== true
  const currentPendingScanDates = current?.pendingScanDates ?? []
  const coveredScanDates =
    options.coverage === 'full' ? currentPendingScanDates : options.coveredScanDates
  const pendingScanDates = clearCovered
    ? subtractCodexSessionBackfillDates(currentPendingScanDates, coveredScanDates)
    : mergeCodexSessionBackfillDates(currentPendingScanDates, options.coveredScanDates)
  const scanPosition = generationCurrent ? nextScanPosition(current, options) : current
  const payload = {
    ...current?.raw,
    version: CODEX_SESSION_BACKFILL_MARKER_VERSION,
    systemSessionsRoot,
    // Records the retained full-history baseline, including after a bounded pass.
    coverage: options.coverage === 'full' || current?.hasBaseline === true ? 'full' : 'bounded',
    completedAt: Date.now(),
    launchActive: !clearCovered || options.resumed || replayFullScan,
    scanFrom: scanPosition?.scanFrom,
    scanCheckpoint: scanPosition?.scanCheckpoint,
    scanCursor: scanPosition?.scanCursor,
    scanCursorFrom: scanPosition?.scanCursorFrom,
    fullScanReplayRequired: walkedFullHistory ? false : current?.fullScanReplayRequired,
    // Only a walk over all dates that reached the end visits every `.jsonl.zst` legacy walks skipped.
    compressedRolloutWalkOwed:
      current?.compressedRolloutWalkOwed === true && !(reachedEnd && !options.scanFrom),
    // Empty bounded scans must not erase the count from the full-history baseline.
    baselineScannedFiles:
      options.coverage === 'full' ? summary.scannedFiles : current?.baselineScannedFiles,
    summary,
    // Clear full-scan demand only if no launch overtook the full walk.
    ...describePendingScanDates(
      pendingScanDates,
      current?.needsFullScan === true && !(walkedFullHistory && !replayFullScan)
    )
  }
  return publishSessionMarker(
    markerPath,
    `${JSON.stringify(payload, null, 2)}\n`,
    () => options.canCommit() && snapshotGeneration === markerInvalidationGeneration
  )
}

/** Retain the full-history baseline while adding dates; returns whether a full scan is owed. */
export function markCodexSessionBackfillMarkerPending(
  markerPath: string,
  systemSessionsRoot: string,
  scanDates: readonly CodexSessionBackfillDate[] = []
): boolean {
  // Prevent older in-flight passes from clearing these dates.
  markerInvalidationGeneration += 1
  const record = readMarkerRecord(markerPath)
  if (record && !matchesTargetRoot(record, systemSessionsRoot)) {
    return true
  }
  const pendingScanDates = mergeCodexSessionBackfillDates(record?.pendingScanDates, scanDates)
  const pending = describePendingScanDates(pendingScanDates, record?.needsFullScan === true)
  if (pendingScanDates.length === record?.pendingScanDates.length && record.launchActive) {
    return record.needsFullScan
  }
  try {
    writeMarkerRecord(markerPath, {
      version: CODEX_SESSION_BACKFILL_MARKER_VERSION,
      systemSessionsRoot,
      coverage: 'bounded',
      // Preserve existing version/coverage, including v3's implicit full baseline.
      ...record?.raw,
      launchActive: true,
      ...pending
    })
  } catch (error) {
    console.warn('[codex-session-backfill] Failed to record pending scan dates:', error)
    try {
      // Force a full rescan rather than lose an unrecorded launch date.
      rmSync(markerPath, { force: true })
    } catch (fallbackError) {
      throw new AggregateError(
        [error, fallbackError],
        'Failed to record pending Codex session backfill scan dates'
      )
    }
    return true
  }
  return pending.needsFullScan
}

/** Owe a full walk for launches whose rollout dates could not be recorded. */
export function markCodexSessionBackfillMarkerNeedsFullScan(
  markerPath: string,
  newFullScanRequest = false
): void {
  // Prevent older in-flight passes from clearing this demand.
  markerInvalidationGeneration += 1
  const record = readMarkerRecord(markerPath)
  // No marker already means no baseline, so the next pass walks everything.
  if (!record) {
    return
  }
  if (record.needsFullScan && (!newFullScanRequest || record.fullScanReplayRequired)) {
    return
  }
  try {
    writeMarkerRecord(markerPath, {
      ...record.raw,
      pendingScanDates: [],
      needsFullScan: true,
      // New demand replays the prefix after the owed tail, preserving tail progress.
      fullScanReplayRequired: record.needsFullScan && newFullScanRequest,
      scanCursor: record.needsFullScan ? record.scanCursor : undefined,
      scanCursorFrom: record.needsFullScan ? record.scanCursorFrom : undefined,
      scanCheckpoint: record.needsFullScan ? record.scanCheckpoint : undefined
    })
  } catch (error) {
    console.warn('[codex-session-backfill] Failed to record full-scan demand:', error)
    rmSync(markerPath, { force: true })
  }
}

function readMarkerRecord(markerPath: string): CodexSessionBackfillMarkerRecord | null {
  try {
    return parseCodexSessionBackfillMarkerRecord(readFileSync(markerPath, 'utf-8'))
  } catch {
    return null
  }
}

async function readBackgroundMarker(
  markerPath: string
): Promise<CodexSessionBackfillMarkerRecord | null> {
  try {
    return parseCodexSessionBackfillMarkerRecord(await readFile(markerPath, 'utf-8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

// Target changes require recertification; normalize Windows aliases of the same directory.
function matchesTargetRoot(
  record: CodexSessionBackfillMarkerRecord,
  systemSessionsRoot: string
): boolean {
  return (
    normalizeRuntimePathForComparison(record.systemSessionsRoot) ===
    normalizeRuntimePathForComparison(systemSessionsRoot)
  )
}

// Preserve legacy full-scan demand while compacting pending dates to their inclusive floor.
function describePendingScanDates(
  pendingScanDates: readonly CodexSessionBackfillDate[],
  stillOwesFullScan: boolean
): { pendingScanDates: readonly CodexSessionBackfillDate[]; needsFullScan: boolean } {
  return { pendingScanDates: pendingScanDates.slice(0, 1), needsFullScan: stillOwesFullScan }
}

function writeMarkerRecord(markerPath: string, record: Record<string, unknown>): void {
  mkdirSync(dirname(markerPath), { recursive: true })
  writeFileAtomically(markerPath, `${JSON.stringify(record, null, 2)}\n`)
}
