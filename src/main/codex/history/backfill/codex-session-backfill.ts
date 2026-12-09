import { dirname, join } from 'node:path'
import {
  getCodexSessionBackfillStateDirPath,
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { runCodexSessionIndexHeal } from '../index/codex-session-index-heal'
import {
  isOverflowHealRetryDue,
  isUnsupportedHealRetryDue,
  readCodexSessionIndexHealState
} from '../index/codex-session-index-heal-retry-state'
import type {
  CodexSessionIndexHealPaths,
  PendingHealThread
} from '../index/codex-session-index-heal-state'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import {
  captureCodexSessionBackfillMarkerGeneration,
  markCodexSessionBackfillMarkerNeedsFullScan,
  readCodexSessionBackfillBaseline,
  writeCodexSessionBackfillMarker as writeBackfillMarker
} from './codex-session-backfill-marker'
import { resolveCodexSessionBackfillScanPlan } from './codex-session-backfill-scan-dates'
import type {
  CodexSessionBackfillOptions,
  CodexSessionBackfillPaths,
  CodexSessionBackfillScanProgress,
  CodexSessionBackfillSummary
} from './codex-session-backfill-types'
import {
  backfillManagedCodexSessionsIntoSystemHome,
  probeCodexBackfillTargetOrSkip
} from './codex-session-backfill-walk'

export { backfillManagedCodexSessionsIntoSystemHome, probeCodexBackfillTargetOrSkip }

/** Custom CODEX_HOME users need history where their own codex resume looks. */
export function resolveCodexSessionBackfillPaths(
  systemCodexHomePathOverride?: string
): CodexSessionBackfillPaths {
  const stateDir = getCodexSessionBackfillStateDirPath()
  return {
    managedSessionsRoot: join(getOrcaManagedCodexHomePath(), 'sessions'),
    systemSessionsRoot: join(systemCodexHomePathOverride || getSystemCodexHomePath(), 'sessions'),
    markerPath: join(stateDir, 'backfill-complete.json')
  }
}

export async function runCodexSessionBackfillAndHealPass(
  paths: CodexSessionBackfillPaths,
  options: CodexSessionBackfillOptions = {}
): Promise<CodexSessionBackfillSummary | null> {
  const stateDir = dirname(paths.markerPath)
  const healPaths: CodexSessionIndexHealPaths = {
    systemSessionsRoot: paths.systemSessionsRoot,
    healStatePath: join(stateDir, 'index-heal-state.json')
  }
  const now = options.healOptions?.now?.() ?? Date.now()
  const loadedHealState = await readCodexSessionIndexHealState(healPaths)
  const recoveryScanNeeded =
    loadedHealState.corrupt ||
    isUnsupportedHealRetryDue(loadedHealState.state, now) ||
    isOverflowHealRetryDue(loadedHealState.state, now)
  const forceFullScan = options.fullScanRequired === true || recoveryScanNeeded
  if (forceFullScan && !loadedHealState.readError && !options.onMarkerCommitReady) {
    // Pass newFullScanRequest=true on recovery so any in-progress cursor replays earlier chunks.
    markCodexSessionBackfillMarkerNeedsFullScan(paths.markerPath, recoveryScanNeeded)
  }
  const markerGeneration = captureCodexSessionBackfillMarkerGeneration()
  const storedBaseline = readCodexSessionBackfillBaseline(
    paths.markerPath,
    paths.systemSessionsRoot
  )
  // In worker mode, reflect full-scan recovery in memory without writing the marker from the worker.
  const baseline =
    forceFullScan && options.onMarkerCommitReady && storedBaseline
      ? {
          ...storedBaseline,
          hasBaseline: false,
          scanFrom: undefined,
          pendingScanDates: [],
          needsScan: true
        }
      : storedBaseline
  const scanPlan =
    recoveryScanNeeded && options.boundedScan !== true
      ? { boundedScan: false, scanFrom: undefined }
      : resolveCodexSessionBackfillScanPlan(baseline, {
          ...options,
          fullScanRequired: forceFullScan
        })
  const runHeal = (items: readonly PendingHealThread[], hasMoreRecoveryChunks = false) =>
    runCodexSessionIndexHeal(healPaths, items, {
      ...options.healOptions,
      passStartedAt: now,
      shouldStop: options.shouldStop,
      loadedState: loadedHealState,
      hasMoreRecoveryChunks
    })
  if (!scanPlan) {
    await runHeal([])
    return null
  }

  const candidates = new Map<string, PendingHealThread>()
  const progress: CodexSessionBackfillScanProgress = { recentDates: [], truncated: false }
  const summary = await backfillManagedCodexSessionsIntoSystemHome(
    paths,
    {
      ...options,
      ...scanPlan,
      onHealCandidate: (targetPath) => {
        options.onHealCandidate?.(targetPath)
        if (loadedHealState.readError) {
          return
        }
        const parsed = parseCodexRolloutThreadId(targetPath)
        if (parsed) {
          candidates.set(parsed.threadId, { ...parsed, rolloutPath: targetPath })
        }
      }
    },
    progress
  )
  if (summary.stopped || options.shouldStop?.() === true) {
    logPassSummary(summary)
    return summary
  }

  const coverage =
    !scanPlan.scanFrom && (!scanPlan.boundedScan || (!baseline?.hasBaseline && !progress.truncated))
      ? 'full'
      : 'bounded'
  const heal = await runHeal([...candidates.values()], progress.truncated)
  Object.assign(summary, {
    healOutcome: heal.outcome,
    healedThreads: heal.healedThreads,
    missingHealThreads: heal.missingThreads,
    failedHealThreads: heal.failedThreads
  })
  summary.stopped ||= heal.outcome === 'stopped'
  const healSettled =
    heal.outcome === 'completed' || heal.outcome === 'up-to-date' || heal.outcome === 'unsupported'
  // Certify only after heal settles this pass's candidates so a crash reruns the same scan.
  if (
    !summary.stopped &&
    options.shouldStop?.() !== true &&
    summary.failedFiles === 0 &&
    summary.failedDirectories === 0 &&
    healSettled
  ) {
    const commit = {
      coverage,
      coveredScanDates: baseline?.pendingScanDates ?? [],
      progress,
      resumed: !!scanPlan.scanCursor,
      scanFrom: scanPlan.scanFrom,
      retainPendingScanDates: options.retainPendingScanDates === true
    } as const
    if (options.onMarkerCommitReady) {
      options.onMarkerCommitReady(commit)
    } else if (options.canWriteCompletionMarker?.() !== false) {
      writeBackfillMarker(paths.markerPath, paths.systemSessionsRoot, summary, markerGeneration, {
        coverage: commit.coverage,
        coveredScanDates: commit.coveredScanDates,
        progress: commit.progress,
        resumed: commit.resumed,
        scanFrom: commit.scanFrom,
        retainPendingScanDates: commit.retainPendingScanDates
      })
    }
  }
  logPassSummary(summary)
  return summary
}

function logPassSummary(s: CodexSessionBackfillSummary): void {
  if (
    s.linkedFiles ||
    s.failedFiles ||
    s.failedDirectories ||
    s.skippedUnsupportedFilesystemFiles ||
    s.healedThreads ||
    s.failedHealThreads
  ) {
    console.info(
      `[codex-session-backfill] pass scanned=${s.scannedFiles} linked=${s.linkedFiles} existing=${s.skippedExistingFiles} failed=${s.failedFiles} dirsFailed=${s.failedDirectories} heal=${s.healOutcome ?? 'skipped'} healed=${s.healedThreads ?? 0} healFailed=${s.failedHealThreads ?? 0}`
    )
  }
}
