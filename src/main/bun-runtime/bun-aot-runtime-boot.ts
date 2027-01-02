import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import process from 'node:process'
import type {
  BunAotRolloutEnrollment,
  BunAotStagedHelper
} from '#shared/runtime/bun-aot-rollout-policy'
import {
  ORCA_DISABLE_BUN_AOT_RUNTIME_ENV,
  setInstalledBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import type { DaemonAdoptedAppVersionMatch } from '#shared/telemetry/daemon-adoption-telemetry'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { errorMessage } from '#shared/errors/error-message'
import { track } from '../telemetry/client'
import { linuxPackageTypeProps } from '../telemetry/linux-platform-props'
import {
  bunAotDisabledAfterFailureMarkerPath,
  downloadAndVerifyBunAotBinary,
  resolveAvailableBunAotBinary,
  resolveBunAotTarget,
  type SupportedBunAotPlatform,
  sanitizeBunAotTelemetryErrorCode
} from './bun-aot-runtime-download'
import { setBunAotHealthEnrollment } from './bun-aot-runtime-health'

type BunAotLifecycleAction =
  | 'download_started'
  | 'download_stalled'
  | 'download_cancelled'
  | 'download_failed'
  | 'download_succeeded'
  | 'removed'
  | 'boot_active'
  | 'boot_fallback'
  | 'auto_disabled'

export function trackBunAotLifecycle(
  action: BunAotLifecycleAction,
  extra: Omit<EventProps<'bun_aot_runtime_lifecycle'>, 'action' | 'platform' | 'arch'> = {}
): void {
  const target = resolveBunAotTarget()
  if (target) {
    track('bun_aot_runtime_lifecycle', {
      action,
      platform: target.platform,
      arch: target.arch,
      ...linuxPackageTypeProps(),
      ...extra
    })
  }
}

export function trackBunAotRuntimeBootOutcome(
  binaryPresent: boolean,
  options?: { enrollment?: BunAotRolloutEnrollment; errorCode?: string }
): void {
  trackBunAotLifecycle(binaryPresent ? 'boot_active' : 'boot_fallback', {
    ...(options?.enrollment ? { enrollment: options.enrollment } : {}),
    ...(binaryPresent ? {} : { error_code: options?.errorCode ?? 'binary_missing' })
  })
}

export function trackBunAotRuntimeAutoDisabled(
  errorCode: string,
  enrollment?: BunAotRolloutEnrollment,
  daemonAppVersionMatch?: DaemonAdoptedAppVersionMatch,
  endedByRestart?: boolean
): void {
  trackBunAotLifecycle('auto_disabled', {
    error_code: errorCode,
    ...(enrollment ? { enrollment } : {}),
    ...(daemonAppVersionMatch ? { daemon_app_version_match: daemonAppVersionMatch } : {}),
    ...(endedByRestart ? { ended_by_restart: true } : {})
  })
}

export async function hasBunAotDisabledAfterFailureMarker(
  userDataPath: string,
  appVersion: string,
  stagedHelper?: BunAotStagedHelper
): Promise<boolean> {
  const markerPath = bunAotDisabledAfterFailureMarkerPath(userDataPath, appVersion, stagedHelper)
  return access(markerPath).then(
    () => true,
    () => false
  )
}

const failureMarkerQueues = new Map<string, Promise<void>>()

function enqueueFailureMarkerOp(markerPath: string, op: () => Promise<void>): Promise<void> {
  const prev = failureMarkerQueues.get(markerPath) ?? Promise.resolve()
  const next = prev.then(op, op)
  failureMarkerQueues.set(markerPath, next)
  void next.finally(() => {
    if (failureMarkerQueues.get(markerPath) === next) {
      failureMarkerQueues.delete(markerPath)
    }
  })
  return next
}

export async function writeBunAotDisabledAfterFailureMarker(
  userDataPath: string,
  appVersion: string,
  reason: string,
  stagedHelper?: BunAotStagedHelper
): Promise<void> {
  const markerPath = bunAotDisabledAfterFailureMarkerPath(userDataPath, appVersion, stagedHelper)
  await enqueueFailureMarkerOp(markerPath, async () => {
    await mkdir(dirname(markerPath), { recursive: true }).catch(() => {})
    await writeFile(markerPath, `${reason}\n`).catch(() => {})
  })
}

export async function clearBunAotDisabledAfterFailureMarker(
  userDataPath: string,
  appVersion: string,
  stagedHelper?: BunAotStagedHelper
): Promise<void> {
  const markerPath = bunAotDisabledAfterFailureMarkerPath(userDataPath, appVersion, stagedHelper)
  await enqueueFailureMarkerOp(markerPath, async () => {
    await rm(markerPath, { force: true }).catch(() => {})
  })
}

function createStallTimer(
  timeoutMs: number,
  onStall: () => void
): { arm: () => void; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  return {
    arm: () => {
      clear()
      timer = setTimeout(onStall, timeoutMs)
    },
    clear
  }
}

export async function runManagedBunAotDownload(options: {
  url: string
  installPath: string
  platform: SupportedBunAotPlatform
  signal: AbortSignal
  stallTimeoutMs: number
  progressIntervalMs: number
  isCurrent: () => boolean
  getDownloadedBytes: () => number
  onState: (next: {
    state: 'downloading' | 'stalled' | 'verifying' | 'ready' | 'error'
    downloadedBytes?: number
    totalBytes?: number | null
    binaryPath?: string | null
    bundled?: boolean
    error?: string | null
    stalledSeconds?: number
  }) => void
  onNoExecError?: () => void
}): Promise<void> {
  const startedAt = Date.now()
  let lastProgressBroadcastAt = 0
  let stallTracked = false
  const stallTimer = createStallTimer(options.stallTimeoutMs, () => {
    if (!options.isCurrent()) {
      return
    }
    if (!stallTracked) {
      stallTracked = true
      trackBunAotLifecycle('download_stalled', {
        duration_ms: Date.now() - startedAt,
        bytes: options.getDownloadedBytes()
      })
    }
    options.onState({
      state: 'stalled',
      stalledSeconds: Math.round(options.stallTimeoutMs / 1000)
    })
  })
  trackBunAotLifecycle('download_started')
  options.onState({ state: 'downloading', binaryPath: null })
  stallTimer.arm()
  try {
    const { downloadedBytes, totalBytes } = await downloadAndVerifyBunAotBinary({
      url: options.url,
      installPath: options.installPath,
      platform: options.platform,
      signal: options.signal,
      onProgress: (bytes, total) => {
        if (!options.isCurrent()) {
          return
        }
        stallTimer.arm()
        const now = Date.now()
        if (
          bytes === 0 ||
          (total !== null && bytes >= total) ||
          now - lastProgressBroadcastAt >= options.progressIntervalMs
        ) {
          lastProgressBroadcastAt = now
          options.onState({
            state: 'downloading',
            downloadedBytes: bytes,
            totalBytes: total,
            stalledSeconds: 0
          })
        }
      },
      onVerifying: (bytes, total) => {
        if (!options.isCurrent()) {
          return
        }
        stallTimer.clear()
        options.onState({ state: 'verifying', downloadedBytes: bytes, totalBytes: total })
      }
    })
    if (!options.isCurrent()) {
      return
    }
    trackBunAotLifecycle('download_succeeded', {
      duration_ms: Date.now() - startedAt,
      bytes: downloadedBytes
    })
    options.onState({
      state: 'ready',
      downloadedBytes,
      totalBytes,
      binaryPath: options.installPath,
      bundled: false,
      error: null,
      stalledSeconds: 0
    })
  } catch (error: unknown) {
    const elapsed = { duration_ms: Date.now() - startedAt, bytes: options.getDownloadedBytes() }
    if (options.signal.aborted) {
      trackBunAotLifecycle('download_cancelled', elapsed)
      return
    }
    if (!options.isCurrent()) {
      return
    }
    const message = errorMessage(error)
    const errorCode = sanitizeBunAotTelemetryErrorCode(error)
    if (errorCode === 'noexec_filesystem') {
      options.onNoExecError?.()
    }
    trackBunAotLifecycle('download_failed', { ...elapsed, error_code: errorCode })
    options.onState({ state: 'error', error: message, stalledSeconds: 0 })
  } finally {
    stallTimer.clear()
  }
}

export type BunAotBootInitResult = {
  active: boolean
  bundled: boolean
  disabledAfterFailure: boolean
}

export async function initializeInstalledBunAotRuntime(options: {
  enabled: boolean
  userDataPath: string
  appVersion: string
  resourcesPath?: string
  enrollment?: BunAotRolloutEnrollment
  trackBoot?: boolean
}): Promise<BunAotBootInitResult> {
  // Return before touching disk whenever Bun AOT is disabled so default profiles pay zero startup I/O.
  if (
    !options.enabled ||
    process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1' ||
    !resolveBunAotTarget()
  ) {
    setInstalledBunAotRuntimePath(null)
    setBunAotHealthEnrollment(undefined)
    return { active: false, bundled: false, disabledAfterFailure: false }
  }
  const disabledAfterFailure = await hasBunAotDisabledAfterFailureMarker(
    options.userDataPath,
    options.appVersion
  )
  if (disabledAfterFailure) {
    setInstalledBunAotRuntimePath(null)
    setBunAotHealthEnrollment(undefined)
    if (options.trackBoot !== false) {
      trackBunAotRuntimeBootOutcome(false, {
        enrollment: options.enrollment,
        errorCode: 'disabled_after_failure'
      })
    }
    return { active: false, bundled: false, disabledAfterFailure: true }
  }
  const available = await resolveAvailableBunAotBinary({
    userDataPath: options.userDataPath,
    appVersion: options.appVersion,
    resourcesPath: options.resourcesPath
  })
  setInstalledBunAotRuntimePath(available ? available.path : null)
  setBunAotHealthEnrollment(available ? options.enrollment : undefined)
  if (options.trackBoot !== false) {
    trackBunAotRuntimeBootOutcome(available !== null, { enrollment: options.enrollment })
  }
  return {
    active: available !== null,
    bundled: available?.bundled ?? false,
    disabledAfterFailure: false
  }
}
