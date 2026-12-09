import { lstat, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import {
  getCodexSessionBackfillStateDirPath,
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { runCodexSessionIndexHeal } from '../index/codex-session-index-heal'
import {
  hasDueFailedHealThreads,
  isOverflowHealRetryDue,
  isUnsupportedHealRetryDue,
  readCodexSessionIndexHealState,
  type CodexSessionIndexHealPaths,
  type PendingHealThread
} from '../index/codex-session-index-heal-state'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { forEachCodexSessionLedgerRecord } from '../rollouts/codex-session-ledger-stream'
import { isCodexSessionRolloutPath } from './codex-session-backfill-date'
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

const SECONDARY_LEGACY_FILES = ['index-heal-ledger.jsonl', 'index-heal-complete.json'] as const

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
  const legacyAuditPath = join(stateDir, 'audit.jsonl')
  const hasLegacyAudit = await lstat(legacyAuditPath).then(
    () => true,
    () => false
  )
  const healPaths: CodexSessionIndexHealPaths = {
    systemSessionsRoot: paths.systemSessionsRoot,
    healStatePath: join(stateDir, 'index-heal-state.json')
  }
  const now = options.healOptions?.now?.() ?? Date.now()
  const loadedHealState = await readCodexSessionIndexHealState(healPaths)
  const recoveryScanNeeded =
    hasLegacyAudit ||
    loadedHealState.corrupt ||
    isUnsupportedHealRetryDue(loadedHealState.state, now) ||
    isOverflowHealRetryDue(loadedHealState.state, now)
  const forceFullScan = options.fullScanRequired === true || recoveryScanNeeded
  if (forceFullScan && !loadedHealState.readError) {
    // Pass newFullScanRequest=true on recovery so any in-progress cursor replays earlier chunks.
    markCodexSessionBackfillMarkerNeedsFullScan(paths.markerPath, recoveryScanNeeded)
  }
  const markerGeneration = captureCodexSessionBackfillMarkerGeneration()
  const baseline = readCodexSessionBackfillBaseline(paths.markerPath, paths.systemSessionsRoot)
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
    if (hasDueFailedHealThreads(loadedHealState.state, now)) {
      await runHeal([])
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
  const legacyTargets =
    hasLegacyAudit && coverage === 'full' && !progress.truncated && !loadedHealState.readError
      ? await readLegacyHealTargets(legacyAuditPath, paths.systemSessionsRoot)
      : null
  for (const [id, target] of legacyTargets ?? []) {
    if (!candidates.has(id)) {
      candidates.set(id, target)
    }
  }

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
  const legacyTargetsSettled =
    legacyTargets !== null &&
    (heal.outcome === 'up-to-date' ||
      (heal.outcome === 'completed' && !heal.failedEntriesEvicted) ||
      (heal.outcome === 'unsupported' && legacyTargets.size === 0))
  // Certify only after heal settles this pass's candidates so a crash reruns the same scan.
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
    if (legacyTargetsSettled) {
      await removeLegacyFilesKeepTriggerLast(stateDir)
    }
  }
  logPassSummary(summary)
  return summary
}

async function readLegacyHealTargets(
  auditPath: string,
  sessionsRoot: string
): Promise<Map<string, PendingHealThread> | null> {
  const targets = new Map<string, PendingHealThread>()
  try {
    await forEachCodexSessionLedgerRecord(
      auditPath,
      ({ action, target }) => {
        if (
          (action === 'hardlink' || action === 'copy' || action === 'existing') &&
          typeof target === 'string' &&
          isAbsolute(target) &&
          isCodexSessionRolloutPath(sessionsRoot, target.replace(/\.zst$/i, ''))
        ) {
          const parsed = parseCodexRolloutThreadId(target)
          if (parsed) {
            targets.set(parsed.threadId, { ...parsed, rolloutPath: normalize(target) })
          }
        }
      },
      { throwOnReadFailure: true }
    )
    return targets
  } catch (error) {
    console.warn('[codex-session-backfill] Failed to read legacy audit:', error)
    return null
  }
}

/** Delete audit.jsonl last so any partial cleanup failure retries on the next pass. */
async function removeLegacyFilesKeepTriggerLast(stateDir: string): Promise<void> {
  const results = await Promise.all(
    SECONDARY_LEGACY_FILES.map((name) =>
      rm(join(stateDir, name), { force: true }).then(
        () => true,
        (error: unknown) => {
          console.warn(`[codex-session-backfill] Failed to remove legacy ${name}:`, error)
          return false
        }
      )
    )
  )
  if (results.every(Boolean)) {
    await rm(join(stateDir, 'audit.jsonl'), { force: true }).catch((error: unknown) => {
      console.warn('[codex-session-backfill] Failed to remove legacy audit.jsonl:', error)
    })
  }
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
