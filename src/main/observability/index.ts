// Keep diagnostics isolated from product telemetry, including duplicated CI detection.
// DNT/ORCA_TELEMETRY_DISABLED disable uploads but retain local logs;
// ORCA_DIAGNOSTICS_DISABLED and CI disable both.

import {
  createLocalFileSink,
  DEFAULT_MAX_FILES,
  getRotatedFamilySize,
  type LocalFileSink
} from './local-file-sink'
import { getDaemonLogFilePath, getOrcadTraceFilePath, getTraceFilePath } from './logs-directory'
import { DAEMON_LOG_MAX_FILES } from '../daemon/observability/daemon-file-log'
import {
  bundleCutoffMs,
  collectCoreTraceLines,
  collectBundle as _collectBundle,
  type CollectBundleOptions,
  type CollectedBundle
} from './bundle'
import {
  deleteBundle as _deleteBundle,
  uploadBundle as _uploadBundle,
  type DeleteBundleOptions,
  type UploadBundleOptions,
  type UploadBundleResult
} from './diagnostic-bundle-upload'
import { flushRelayHistory, relayHistoryRecord } from './relay-history'
import { setActiveSink, startSpan } from './tracer'
import { setSecurePathHardeningReporter } from '../../shared/secure-storage/secure-path-hardening-report'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'

const CI_ENV_VARS = [
  'CI',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'CIRCLECI',
  'TRAVIS',
  'BUILDKITE',
  'JENKINS_URL',
  'TEAMCITY_VERSION'
] as const

export type ObservabilityConsent = {
  readonly localFileEnabled: boolean
  readonly bundleEnabled: boolean
  readonly disabledReason?:
    | 'do_not_track'
    | 'orca_telemetry_disabled'
    | 'orca_diagnostics_disabled'
    | 'ci'
}

function envOn(name: string): boolean {
  const v = process.env[name]
  if (!v) {
    return false
  }
  const norm = v.trim().toLowerCase()
  return norm === '1' || norm === 'true'
}

function inCI(): boolean {
  return CI_ENV_VARS.some((v) => process.env[v] !== undefined && process.env[v] !== '')
}

export function resolveObservabilityConsent(): ObservabilityConsent {
  const dnt = envOn('DO_NOT_TRACK')
  const orcaDisabled = envOn('ORCA_TELEMETRY_DISABLED')
  const diagnosticsDisabled = envOn('ORCA_DIAGNOSTICS_DISABLED')
  const ci = inCI()

  if (ci) {
    return {
      localFileEnabled: false,
      bundleEnabled: false,
      disabledReason: 'ci'
    }
  }
  if (diagnosticsDisabled) {
    return {
      localFileEnabled: false,
      bundleEnabled: false,
      disabledReason: 'orca_diagnostics_disabled'
    }
  }
  if (dnt || orcaDisabled) {
    // DNT gates network traffic; local files remain on this machine.
    return {
      localFileEnabled: true,
      bundleEnabled: false,
      disabledReason: dnt ? 'do_not_track' : 'orca_telemetry_disabled'
    }
  }

  return {
    localFileEnabled: true,
    bundleEnabled: true
  }
}

export { getTraceFilePath } from './logs-directory'

const SHUTDOWN_FLUSH_TIMEOUT_MS = 500

let sink: LocalFileSink | null = null
let consent: ObservabilityConsent | null = null
let beforeShutdownFlush: (() => void) | null = null

/** Registers a callback run just before orderly shutdown closes the active trace sink. */
export function setBeforeObservabilityShutdown(hook: (() => void) | null): void {
  beforeShutdownFlush = hook
}

function installLocalSink(filePath: string): void {
  try {
    const localSink = createLocalFileSink({ filePath })
    sink = localSink
    setActiveSink(localSink)
  } catch (error) {
    // Optional diagnostics must not prevent app or host startup.
    console.warn(`[observability] tracing is off: cannot open ${filePath}`, error)
  }
}

/** Override for another process’s trace; desktop traces remain the bundle default. */
export function initObservability(options?: { traceFilePath?: string }): ObservabilityConsent {
  const c = resolveObservabilityConsent()
  consent = c
  if (!c.localFileEnabled) {
    return c
  }
  installLocalSink(options?.traceFilePath ?? getTraceFilePath())
  installSecurePathHardeningReporter()
  return c
}

// Windows GUI builds have no console, so trace ACL hardening failures here.
// Record recovery too, so diagnostics show both entering and leaving degraded state.
function installSecurePathHardeningReporter(): void {
  setSecurePathHardeningReporter((entry) => {
    const span = startSpan('secure-path.windows-acl', {
      attributes: { targetPath: entry.targetPath, stage: entry.stage, detail: entry.detail }
    })
    if (entry.stage === 'recovered') {
      span.end()
      console.info('[secure-path.windows-acl] path hardening recovered', entry)
      return
    }
    span.fail(entry.detail)
    console.warn('[secure-path.windows-acl] failed to restrict path', entry)
  })
}

/** For exits that bypass shutdown. */
export function closeObservabilityOnExit(): void {
  sink?.close()
}

export async function shutdownObservability(): Promise<void> {
  setSecurePathHardeningReporter(null)
  const flush = beforeShutdownFlush
  beforeShutdownFlush = null
  flush?.()
  // Stop new tracer writes before closing and flushing the sink.
  setActiveSink(null)
  // Beside the trace flush, not before it: an update quit gives both one second.
  const historySaved = withTimeout(flushRelayHistory(), SHUTDOWN_FLUSH_TIMEOUT_MS, undefined)
  if (sink) {
    // Keep an orderly quit's in-flight batch; a stalled disk costs quit this long, never a hang.
    await withTimeout(sink.flushAsync(), SHUTDOWN_FLUSH_TIMEOUT_MS, undefined)
    sink?.close()
    sink = null
  }
  await historySaved
  consent = null
}

export type CoreDiagnostics = {
  history: Record<string, unknown> | null
  traces: string[]
}
type CoreDiagnosticsReader = (cutoffMs: number, signal: AbortSignal) => Promise<CoreDiagnostics>
let collectCore: CoreDiagnosticsReader | null = null

export function setCoreDiagnosticsReader(reader: CoreDiagnosticsReader | null): void {
  collectCore = reader
}

export async function flushCoreDiagnostics(cutoffMs: number): Promise<CoreDiagnostics> {
  await sink?.flushAsync()
  return {
    history: relayHistoryRecord(),
    traces: await collectCoreTraceLines(getOrcadTraceFilePath(), DEFAULT_MAX_FILES, cutoffMs)
  }
}

export type DiagnosticsStatus = {
  readonly localFileEnabled: boolean
  readonly bundleEnabled: boolean
  readonly traceFilePath: string
  readonly traceFamilySize: number
  readonly disabledReason?: ObservabilityConsent['disabledReason']
}

export function getDiagnosticsStatus(): DiagnosticsStatus {
  const c = consent ?? resolveObservabilityConsent()
  const traceFilePath = getTraceFilePath()
  const paths = collectCore ? [traceFilePath, getOrcadTraceFilePath()] : [traceFilePath]
  const traceFamilySize = c.localFileEnabled
    ? paths.reduce((total, path) => total + getRotatedFamilySize(path), 0)
    : 0
  return {
    localFileEnabled: c.localFileEnabled,
    bundleEnabled: c.bundleEnabled,
    traceFilePath,
    traceFamilySize,
    ...(c.disabledReason ? { disabledReason: c.disabledReason } : {})
  }
}

/** Never include install_id: bundles use independent submission IDs. */
export async function collectDiagnosticBundle(
  meta: Pick<
    CollectBundleOptions,
    'appVersion' | 'platform' | 'arch' | 'osRelease' | 'orcaChannel' | 'lookbackMinutes'
  > & { nativeHangCaptureId?: string }
): Promise<CollectedBundle> {
  // Flush before collection so the bundle includes the user’s latest action.
  const core = collectCore
  const signal = core ? AbortSignal.timeout(2000) : null
  const cutoffMs = bundleCutoffMs(meta.lookbackMinutes)
  const [diagnostics] = await Promise.all([
    core && signal
      ? waitForPromiseWithSignal(core(cutoffMs, signal), signal).catch(() => null)
      : null,
    sink?.flushAsync()
  ])
  const { nativeHangCaptureId, ...bundleMeta } = meta
  let nativeHangRecord: Record<string, unknown> | undefined
  if (process.platform === 'darwin' && resolveObservabilityConsent().localFileEnabled) {
    const [captures, paths] = await Promise.all([
      import('../hang-watchdog/native-hang-capture-store'),
      import('../persistence/loading-store/user-data-path')
    ])
    const capture = await captures.readNativeHangCapture(
      captures.nativeHangCaptureDirectory(paths.getCanonicalUserDataPath()),
      nativeHangCaptureId
    )
    nativeHangRecord = capture
      ? { type: 'native-hang-capture', status: 'complete', ...capture.artifact }
      : nativeHangCaptureId
        ? { type: 'native-hang-capture', status: 'unavailable', captureId: nativeHangCaptureId }
        : undefined
  }
  const options: CollectBundleOptions = {
    traceFilePath: getTraceFilePath(),
    // A core that ended or hangs cannot send its traces: read what it saved.
    coreTraceLines:
      diagnostics?.traces ??
      (core
        ? await collectCoreTraceLines(getOrcadTraceFilePath(), DEFAULT_MAX_FILES, cutoffMs)
        : undefined),
    maxFiles: DEFAULT_MAX_FILES,
    // The daemon writes a separate file; collection does not glob the directory.
    daemonLogFilePath: getDaemonLogFilePath(),
    daemonLogMaxFiles: DAEMON_LOG_MAX_FILES,
    ...bundleMeta,
    nativeHangRecord,
    relayHistoryRecord: (core ? diagnostics?.history : relayHistoryRecord()) ?? undefined
  }
  return _collectBundle(options, cutoffMs)
}

export async function uploadDiagnosticBundle(
  opts: UploadBundleOptions
): Promise<UploadBundleResult> {
  return _uploadBundle(opts)
}

export async function deleteDiagnosticBundle(opts: DeleteBundleOptions): Promise<void> {
  return _deleteBundle(opts)
}
