import { lstat, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runCodexSessionIndexHeal } from '../index/codex-session-index-heal'
import {
  hasDueFailedHealThreads,
  isUnsupportedHealRetryDue,
  readCodexSessionIndexHealState,
  type CodexSessionIndexHealPaths,
  type PendingHealThread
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
import { backfillManagedCodexSessionsIntoSystemHome } from './codex-session-backfill'

const LEGACY_FILES = ['audit.jsonl', 'index-heal-ledger.jsonl', 'index-heal-complete.json'] as const

export async function runCodexSessionBackfillAndHealPass(
  paths: CodexSessionBackfillPaths,
  options: CodexSessionBackfillOptions = {}
): Promise<CodexSessionBackfillSummary | null> {
  const stateDir = dirname(paths.markerPath)
  const hasLegacyAudit = await lstat(join(stateDir, 'audit.jsonl')).then(
    () => true,
    () => false
  )
  const healPaths: CodexSessionIndexHealPaths = {
    systemSessionsRoot: paths.systemSessionsRoot,
    healStatePath: join(stateDir, 'index-heal-state.json')
  }
  const now = options.healOptions?.now?.() ?? Date.now()
  const loadedHealState = await readCodexSessionIndexHealState(healPaths)
  const unsupportedRetryDue = isUnsupportedHealRetryDue(loadedHealState.state, now)
  const forceFullScan = options.fullScanRequired === true || hasLegacyAudit || unsupportedRetryDue
  if (forceFullScan) {
    markCodexSessionBackfillMarkerNeedsFullScan(paths.markerPath)
  }
  const markerGeneration = captureCodexSessionBackfillMarkerGeneration()
  const baseline = readCodexSessionBackfillBaseline(paths.markerPath, paths.systemSessionsRoot)
  const scanPlan =
    (hasLegacyAudit || unsupportedRetryDue) && options.boundedScan !== true
      ? { boundedScan: false, scanFrom: undefined }
      : resolveCodexSessionBackfillScanPlan(baseline, {
          ...options,
          fullScanRequired: forceFullScan
        })
  if (!scanPlan) {
    if (hasDueFailedHealThreads(loadedHealState.state, now)) {
      await runCodexSessionIndexHeal(healPaths, [], {
        ...options.healOptions,
        shouldStop: options.shouldStop,
        loadedState: loadedHealState
      })
    }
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

  const heal = await runCodexSessionIndexHeal(healPaths, [...candidates.values()], {
    ...options.healOptions,
    shouldStop: options.shouldStop,
    loadedState: loadedHealState
  })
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
  const coverage =
    !scanPlan.scanFrom && (!scanPlan.boundedScan || (!baseline?.hasBaseline && !progress.truncated))
      ? 'full'
      : 'bounded'
  if (
    !summary.stopped &&
    options.shouldStop?.() !== true &&
    options.canWriteCompletionMarker?.() !== false &&
    summary.failedFiles === 0 &&
    summary.failedDirectories === 0 &&
    healSettled
  ) {
    writeBackfillMarker(paths.markerPath, paths.systemSessionsRoot, summary, markerGeneration, {
      coverage,
      coveredScanDates: baseline?.pendingScanDates ?? [],
      progress,
      resumed: !!scanPlan.scanCursor,
      scanFrom: scanPlan.scanFrom,
      retainPendingScanDates: options.retainPendingScanDates === true
    })
    if (hasLegacyAudit && coverage === 'full' && !progress.truncated) {
      await Promise.all(
        LEGACY_FILES.map((name) =>
          rm(join(stateDir, name), { force: true }).catch((error: unknown) => {
            console.warn(`[codex-session-backfill] Failed to remove legacy ${name}:`, error)
          })
        )
      )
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
