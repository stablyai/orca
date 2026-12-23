import os from 'node:os'
import { app } from 'electron'
import { isCrashReportReason } from '../../../shared/crash-reporting/crash-reporting'
import type { CrashReportBreadcrumbData } from '../../../shared/crash-reporting/crash-reporting'
import { sanitizeCrashReportString } from '../../../shared/crash-reporting/crash-report-redaction'
import {
  decodePosixWaitStatus,
  describePosixWaitStatus
} from '../../../shared/crash-reporting/posix-wait-status'
import { describeWindowsExitCode } from '../../../shared/crash-reporting/crash-report-exit-code'
import { rendererCrashBreadcrumbOrigin } from '../../../shared/crash-reporting/crash-breadcrumb-origin'
import type { CrashReportStore } from '../reports/crash-report-store'
import { getCrashBreadcrumbSnapshot } from '../breadcrumbs/crash-breadcrumb-store'
import {
  recordCoalescedDurableCrashBreadcrumb,
  recordDurableCrashBreadcrumb
} from '../breadcrumbs/durable-crash-breadcrumb'
import {
  correlateChildProcessDeath,
  trackRendererSiblingAttribution
} from './process-gone-sibling-attribution'
import {
  childProcessNames,
  isWindowsRendererKill,
  MAIN_PROCESS_SURVIVAL_MS,
  shouldRecordProcessGoneCrash,
  type ExpectedTeardownScope,
  type ProcessGoneSource
} from './process-gone-classification'
import { buildProcessGoneCrashDetails } from './process-gone-diagnostics'
import { buildSuppressedProcessGoneBreadcrumbData } from './suppressed-process-gone-breadcrumb'
import { getProcessGoneDedupeKey, processGoneDedupe } from './process-gone-dedupe'
import type { ProcessGoneDedupe } from './process-gone-dedupe'
import {
  findSiblingChildDeaths,
  siblingProcessDeathDetails
} from './process-gone-sibling-correlation'
import { selfInitiatedTreeKillDetails } from './self-initiated-tree-kill-log'
import { getMainProcessLifecycleIdentity } from './main-process-lifecycle-identity'
import { isSystemSessionEnding } from './expected-teardown-state'
import { captureMinidumpSignature, scheduleCrashpadDumpPrune } from '../capture/crashpad-capture'
import { captureLinuxOomKillDetailsAtIncident } from '../memory/pre-gone-host-memory'
import {
  capturePtyTreeMemoryAtIncident,
  renamePtyTreeMemoryDetails
} from '../memory/pre-gone-pty-tree-memory'
import { readCrashpadPipeState } from '../../windows/crashpad-pipe-state'
import { drainActiveSinkAsync, startSpan } from '../../observability/tracer'
import {
  attachProcessGoneMinidumpSignature,
  type MinidumpCapture
} from './process-gone-minidump-attachment'

export type ProcessGoneCrashEvent = {
  source: ProcessGoneSource
  processType: string
  reason: string
  exitCode: number | null
  expectedTeardown: ExpectedTeardownScope
  details: Record<string, unknown>
  webContentsId?: number
}

type CrashReportRecorderStore = Pick<CrashReportStore, 'record' | 'attachDetails'>

const CHILD_CRASHPAD_PROCESS_TYPES: Readonly<Record<string, string>> = {
  gpu: 'gpu-process',
  utility: 'utility',
  zygote: 'zygote'
}

function expectedCrashpadProcessType(event: ProcessGoneCrashEvent): string | null {
  return event.source === 'renderer'
    ? 'renderer'
    : (CHILD_CRASHPAD_PROCESS_TYPES[event.processType.trim().toLowerCase()] ?? null)
}

const captureProcessMinidump: MinidumpCapture = (crashedAtMs, expectedProcessType) =>
  captureMinidumpSignature(crashedAtMs, { expectedProcessType })

// Map pruning uses the caller's window, so match the other 30-second coalescers.
const SUPPRESSED_PROCESS_GONE_COALESCE_MS = 30_000

function processGoneRendererOrigin(event: ProcessGoneCrashEvent): string | undefined {
  return event.webContentsId === undefined
    ? undefined
    : rendererCrashBreadcrumbOrigin(event.webContentsId)
}

// Include service identity so separate recoverable services cannot suppress each other.
function suppressedProcessGoneCoalesceKey(data: CrashReportBreadcrumbData): string {
  return JSON.stringify([
    data.source,
    data.processType,
    data.reason,
    data.exitCode,
    data.expectedTeardown,
    data.serviceName ?? null,
    data.name ?? null,
    data.type ?? null
  ])
}

// Decode POSIX wait statuses and Windows exception codes for spans; exclude launch-failed codes.
function decodedExitCodeAttribute(event: ProcessGoneCrashEvent): Record<string, string> {
  if (event.reason === 'launch-failed' || event.exitCode === null) {
    return {}
  }
  if (process.platform === 'win32') {
    return { 'crash.exit_code_decoded': describeWindowsExitCode(event.exitCode) }
  }
  const decoded = decodePosixWaitStatus(event.exitCode)
  return decoded ? { 'crash.exit_code_decoded': describePosixWaitStatus(decoded) } : {}
}

function persistFailureData(event: ProcessGoneCrashEvent, error: unknown) {
  const errorCode =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
  return {
    ...buildSuppressedProcessGoneBreadcrumbData(event),
    errorName: error instanceof Error ? error.name : typeof error,
    errorMessage: sanitizeCrashReportString(error instanceof Error ? error.message : String(error)),
    ...(errorCode ? { errorCode } : {})
  }
}

export function recordProcessGoneCrash(
  store: CrashReportRecorderStore | null,
  event: ProcessGoneCrashEvent,
  dedupe: ProcessGoneDedupe = processGoneDedupe,
  capture: MinidumpCapture = captureProcessMinidump
): void {
  if (!isCrashReportReason(event.reason)) {
    return
  }
  const goneAt = Date.now()
  const names = childProcessNames(event.details)
  if (event.source === 'child') {
    correlateChildProcessDeath({
      at: goneAt,
      processType: event.processType,
      ...(names.serviceName ? { serviceName: names.serviceName } : {}),
      reason: event.reason,
      exitCode: event.exitCode
    })
  }
  // Suppressed service crash loops also create dumps that need pruning.
  scheduleCrashpadDumpPrune()
  if (
    !shouldRecordProcessGoneCrash({
      platform: process.platform,
      source: event.source,
      processType: event.processType,
      ...names,
      reason: event.reason,
      exitCode: event.exitCode,
      expectedTeardown: event.expectedTeardown
    })
  ) {
    // Coalesce recoverable crash loops to bound breadcrumb, span and forced-flush traffic.
    const suppressedData = buildSuppressedProcessGoneBreadcrumbData(event)
    const origin = processGoneRendererOrigin(event)
    recordCoalescedDurableCrashBreadcrumb({
      name: 'process_gone_suppressed',
      data: suppressedData,
      coalesceKey: origin
        ? `${origin}\u0000${suppressedProcessGoneCoalesceKey(suppressedData)}`
        : suppressedProcessGoneCoalesceKey(suppressedData),
      minIntervalMs: SUPPRESSED_PROCESS_GONE_COALESCE_MS,
      ...(origin ? { origin } : {})
    })
    return
  }
  if (!store) {
    recordDurableCrashBreadcrumb(
      'crash_report_store_unavailable',
      buildSuppressedProcessGoneBreadcrumbData(event),
      'Crash report store unavailable',
      processGoneRendererOrigin(event)
    )
    return
  }

  const key = getProcessGoneDedupeKey(
    event.source,
    event.processType,
    event.reason,
    event.exitCode,
    event.webContentsId
  )
  const claim = dedupe.tryClaim(key)
  if (!claim) {
    return
  }
  const mainProcessLifecycle = getMainProcessLifecycleIdentity()
  const siblingDeaths =
    event.source === 'renderer'
      ? findSiblingChildDeaths({ reason: event.reason, exitCode: event.exitCode, at: goneAt })
      : []
  const siblingDetails =
    siblingDeaths.length > 0 ? siblingProcessDeathDetails(siblingDeaths, goneAt) : {}
  const crashDetails = buildProcessGoneCrashDetails(
    {
      ...event.details,
      ...mainProcessLifecycle,
      ...siblingDetails,
      // Internal and external kills can otherwise produce identical crash details.
      ...selfInitiatedTreeKillDetails(goneAt)
    },
    event.processType
  )
  const breadcrumbs = getCrashBreadcrumbSnapshot(processGoneRendererOrigin(event))
  const reportBreadcrumbs = breadcrumbs?.map(({ origin: _origin, ...breadcrumb }) => breadcrumb)
  const span = startSpan('electron.process_gone', {
    attributes: {
      'crash.source': event.source,
      'crash.process_type': event.processType,
      'crash.reason': event.reason,
      ...(event.exitCode !== null ? { 'crash.exit_code': event.exitCode } : {}),
      ...decodedExitCodeAttribute(event),
      'app.version': app.getVersion(),
      platform: process.platform,
      osRelease: os.release(),
      arch: process.arch,
      electronVersion: process.versions.electron,
      chromeVersion: process.versions.chrome,
      'app.main_process.pid': mainProcessLifecycle.mainProcessPid,
      'app.main_process.launch_id': mainProcessLifecycle.mainProcessLaunchId,
      'app.main_process.started_at': mainProcessLifecycle.mainProcessStartedAt,
      details: crashDetails,
      breadcrumbs: reportBreadcrumbs
    }
  })
  // Start draining on this tick without blocking main on disk I/O.
  span.fail(
    `${event.source} process gone: ${event.processType} ${event.reason} (${event.exitCode ?? 'unknown'})`
  )
  drainActiveSinkAsync()

  if (span.spanId && isWindowsRendererKill(process.platform, event) && !isSystemSessionEnding()) {
    crashDetails.processGoneSpanId = span.spanId
  }
  const crashedAtMs = Date.now()
  const expectedProcessType = expectedCrashpadProcessType(event)
  // Snapshot baseline synchronously at goneAt and read procfs/cgroupfs without blocking main.
  const linuxOomKillDetails = captureLinuxOomKillDetailsAtIncident(goneAt)
  const recorded = store.record({
    source: event.source,
    processType: event.processType,
    reason: event.reason,
    exitCode: event.exitCode,
    appVersion: app.getVersion(),
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    electronVersion: process.versions.electron ?? 'unknown',
    chromeVersion: process.versions.chrome ?? 'unknown',
    details: crashDetails,
    breadcrumbs: reportBreadcrumbs
  })
  if (
    process.platform === 'win32' &&
    event.source === 'renderer' &&
    event.exitCode !== null &&
    event.exitCode >>> 0 === 0xffff7001
  ) {
    void Promise.all([recorded, readCrashpadPipeState()])
      .then(([report, crashpadPipeState]) => store.attachDetails(report.id, { crashpadPipeState }))
      .catch(() => {})
  }
  trackRendererSiblingAttribution(
    event,
    goneAt,
    siblingDeaths,
    (reportId, details) => store.attachDetails(reportId, details),
    recorded,
    buildSuppressedProcessGoneBreadcrumbData(event),
    processGoneRendererOrigin(event)
  )
  void recorded
    .then((report) => {
      if (crashDetails.processGoneSpanId) {
        // An unrelated later main exit must not reclassify a renderer-only incident.
        setTimeout(() => {
          void store.attachDetails(report.id, { mainProcessSurvived: true }).catch(() => {})
        }, MAIN_PROCESS_SURVIVAL_MS).unref()
      }
      void linuxOomKillDetails
        .then((details) =>
          Object.keys(details).length > 0 ? store.attachDetails(report.id, details) : undefined
        )
        .catch(() => {})
      void capturePtyTreeMemoryAtIncident({ allowCachedFallback: false })
        .then((details) =>
          details
            ? store.attachDetails(
                report.id,
                renamePtyTreeMemoryDetails(details, 'ptyTreeMemoryAtDeath')
              )
            : undefined
        )
        .catch(() => {})
      // Keep attachment failures outside the persist chain so they cannot release a persisted claim.
      void attachProcessGoneMinidumpSignature(
        store,
        report.id,
        crashedAtMs,
        expectedProcessType,
        capture
      ).catch((error) => {
        console.error('[crash-reporting] Failed to attach minidump signature:', error)
        recordDurableCrashBreadcrumb(
          'minidump_signature_attach_failed',
          buildSuppressedProcessGoneBreadcrumbData(event),
          error instanceof Error ? error.message : String(error),
          processGoneRendererOrigin(event)
        )
      })
    })
    .catch((error) => {
      dedupe.release(claim)
      console.error('[crash-reporting] Failed to persist crash report:', error)
      const data = persistFailureData(event, error)
      recordDurableCrashBreadcrumb(
        'crash_report_persist_failed',
        data,
        `${String(data.errorName)}: ${String(data.errorMessage)}`,
        processGoneRendererOrigin(event)
      )
    })
}
