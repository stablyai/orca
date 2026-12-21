import { access } from 'node:fs/promises'
import process from 'node:process'
import { isValidAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import { ORCA_DISABLE_BUN_AOT_RUNTIME_ENV } from '../../shared/runtime/desktop-bun-aot-runtime'
import { unrefTimer } from '../../shared/timers/unref-timer'
import { normalizeTagToVersion } from '../../shared/updater/release-channel'
import {
  releaseAssetPolicyChannelForAppVersion,
  type ReleaseAssetPolicyChannel
} from '../remote-policies/release-asset-policy-live-update'
import {
  hasBunAotDisabledAfterFailureMarker,
  writeBunAotDisabledAfterFailureMarker
} from './bun-aot-runtime-boot'
import {
  bunAotRuntimeDownloadUrl,
  bunAotRuntimeInstallPath,
  downloadAndVerifyBunAotBinary,
  isUsableBundledBunAotBinary,
  resolveAvailableBunAotBinary,
  resolveBunAotTarget,
  revokeAllBunAotCliMarkers,
  syncBunAotCliMarker
} from './bun-aot-runtime-download'
import { setBunAotFallbackObserver } from './bun-aot-runtime-health'
import { BUN_AOT_STALL_TIMEOUT_MS, type BunAotRuntimeManager } from './bun-aot-runtime-manager'
import { findLiveDaemonPinnedBunAotVersions, pruneBunAotRuntimes } from './bun-aot-runtime-prune'

export { findLiveDaemonPinnedBunAotVersions, pruneBunAotRuntimes }

const BOOT_SELF_HEAL_BASE_DELAY_MS = 15_000
const BOOT_SELF_HEAL_JITTER_MS = 45_000
export const FALLBACK_CIRCUIT_BREAKER_THRESHOLD = 2

const pathExists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

type PrestageHandler = (nextVersion: string) => Promise<void>

let activePrestageHandler: PrestageHandler | null = null

export function setBunAotRuntimePrestageHandler(handler: PrestageHandler | null): void {
  activePrestageHandler = handler
}

/** Called from electron-updater's `update-downloaded` hook so the next boot starts on Bun AOT. */
export async function prestageBunAotRuntimeForUpdate(nextVersion: string): Promise<void> {
  if (!activePrestageHandler) {
    return
  }
  await activePrestageHandler(nextVersion)
}

export function createBunAotRuntimeLifecycleController(options: {
  userDataPath: string
  appVersion: string
  resourcesPath?: string
  isEnabled: () => boolean
  /** Eligibility ignoring the current version's local failure breaker (used to keep/prestage newer versions). */
  isRolloutEnabled?: () => boolean
  isExplicitOptOut?: () => boolean
  manager: BunAotRuntimeManager
  bundled?: boolean
  disabledAfterFailure?: boolean
  initialFallbackCount?: number
  onAutoDisabled?: (reason: string) => void
}): {
  onBootInitialized: (binaryPresent: boolean) => void
  waitForPendingPrune: () => Promise<void>
  prestageForUpdate: (nextVersion: string) => Promise<void>
  scheduleSelfHealIfNeeded: () => void
  resetCircuitBreaker: () => void
  tripCircuitBreaker: () => void
  cancelPendingWork: (options?: { autoOnly?: boolean }) => void
  revokeCliMarkers: (channel?: ReleaseAssetPolicyChannel) => void
  handleKillSwitch: () => void
  dispose: () => void
} {
  let prestageController: AbortController | null = null
  let inFlightPrestageVersion: string | null = null
  let selfHealTimer: ReturnType<typeof setTimeout> | null = null
  let selfHealAttempted = false
  let disposed = false
  let fallbackCount = options.initialFallbackCount ?? 0
  let circuitBreakerTripped = options.disabledAfterFailure === true
  let markerQueue: Promise<void> = Promise.resolve()
  let activePrune: Promise<void> = Promise.resolve()

  const enqueueMarkerOp = (op: () => Promise<void>): Promise<void> => {
    markerQueue = markerQueue.then(op, op)
    return markerQueue
  }

  const clearSelfHeal = (): void => {
    clearTimeout(selfHealTimer ?? undefined)
    selfHealTimer = null
  }

  const scheduleSelfHealIfNeeded = (): void => {
    if (
      disposed ||
      circuitBreakerTripped ||
      options.bundled ||
      selfHealAttempted ||
      selfHealTimer !== null ||
      !options.isEnabled() ||
      process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1' ||
      !resolveBunAotTarget()
    ) {
      return
    }
    const delayMs =
      BOOT_SELF_HEAL_BASE_DELAY_MS + Math.floor(Math.random() * BOOT_SELF_HEAL_JITTER_MS)
    // Single quiet background download per session; takes effect cleanly on next restart.
    selfHealTimer = setTimeout(() => {
      selfHealTimer = null
      if (disposed || circuitBreakerTripped || selfHealAttempted || !options.isEnabled()) {
        return
      }
      selfHealAttempted = true
      void resolveAvailableBunAotBinary({
        userDataPath: options.userDataPath,
        appVersion: options.appVersion,
        resourcesPath: options.resourcesPath
      })
        .then((available) => {
          if (available || disposed || circuitBreakerTripped || !options.isEnabled()) {
            return
          }
          return options.manager.install({ clearCircuitBreaker: false, source: 'auto' })
        })
        .catch(() => {})
    }, delayMs)
    unrefTimer(selfHealTimer)
  }

  const isRolloutEnabled = (): boolean => options.isRolloutEnabled?.() ?? options.isEnabled()

  const prestageForUpdate = async (rawNextVersion: string): Promise<void> => {
    const nextVersion = normalizeTagToVersion(rawNextVersion.trim())
    const currentChannel = releaseAssetPolicyChannelForAppVersion(options.appVersion)
    const nextChannel = nextVersion ? releaseAssetPolicyChannelForAppVersion(nextVersion) : null
    const target = resolveBunAotTarget()
    if (
      disposed ||
      options.bundled ||
      !nextVersion ||
      !isValidAppVersion(nextVersion) ||
      nextVersion === normalizeTagToVersion(options.appVersion) ||
      currentChannel === null ||
      nextChannel !== currentChannel ||
      !isRolloutEnabled() ||
      process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1' ||
      inFlightPrestageVersion === nextVersion ||
      !target
    ) {
      return
    }
    // Claim in-flight slot synchronously BEFORE any await so kill-switch/opt-out/dedupe always catch it.
    prestageController?.abort()
    const controller = new AbortController()
    prestageController = controller
    inFlightPrestageVersion = nextVersion

    const installPath = bunAotRuntimeInstallPath(options.userDataPath, nextVersion)
    let stallTimer: ReturnType<typeof setTimeout> | null = null
    const clearStall = (): void => {
      clearTimeout(stallTimer ?? undefined)
      stallTimer = null
    }
    const armStall = (): void => {
      clearStall()
      stallTimer = setTimeout(() => controller.abort(), BUN_AOT_STALL_TIMEOUT_MS)
      unrefTimer(stallTimer)
    }
    const authorizeNextVersionCli = (): Promise<void> =>
      enqueueMarkerOp(async () => {
        if (controller.signal.aborted || disposed || !isRolloutEnabled()) {
          return
        }
        await syncBunAotCliMarker({
          userDataPath: options.userDataPath,
          appVersion: nextVersion,
          enabled: true,
          binaryPresent: true
        })
      })
    try {
      await activePrune
      const [nextDisabled, bundledUsable] = await Promise.all([
        hasBunAotDisabledAfterFailureMarker(options.userDataPath, nextVersion),
        isUsableBundledBunAotBinary(options.resourcesPath)
      ])
      if (
        controller.signal.aborted ||
        disposed ||
        !isRolloutEnabled() ||
        nextDisabled ||
        bundledUsable
      ) {
        return
      }
      if (await pathExists(installPath)) {
        await authorizeNextVersionCli()
        return
      }
      if (controller.signal.aborted || disposed || !isRolloutEnabled()) {
        return
      }
      const url = bunAotRuntimeDownloadUrl(nextVersion, target.platform, target.arch)
      armStall()
      await downloadAndVerifyBunAotBinary({
        url,
        installPath,
        signal: controller.signal,
        onProgress: () => armStall(),
        onVerifying: () => armStall()
      })
      await authorizeNextVersionCli()
    } catch {
      // Best-effort pre-stage; boot self-heal handles recovery if offline or unavailable.
    } finally {
      clearStall()
      if (prestageController === controller) {
        prestageController = null
        inFlightPrestageVersion = null
      }
    }
  }

  const onBootInitialized = (binaryPresent: boolean): void => {
    if (disposed || process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1') {
      // Never delete cached binaries when the temporary kill-switch env var is active.
      return
    }
    const enabled = options.isEnabled()
    const rolloutEnabled = isRolloutEnabled()
    const downloadActive = options.manager.isDownloadActive() || inFlightPrestageVersion !== null
    const normalizedAppVersion = normalizeTagToVersion(options.appVersion)
    // Preserve active/healthy rollout binaries and in-flight downloads, but prune confirmed failed inactive binaries.
    const keepCurrent =
      enabled ||
      (rolloutEnabled && !circuitBreakerTripped) ||
      binaryPresent ||
      options.manager.isDownloadActive()
    const keepVersions = new Set<string>([
      ...(keepCurrent ? [normalizedAppVersion] : []),
      ...(inFlightPrestageVersion ? [inFlightPrestageVersion] : [])
    ])
    const pruneChannel = options.isExplicitOptOut?.()
      ? undefined
      : (releaseAssetPolicyChannelForAppVersion(options.appVersion) ?? undefined)
    const pruneRun = pruneBunAotRuntimes({
      userDataPath: options.userDataPath,
      keepVersions,
      keepNewerThanVersion: rolloutEnabled && !options.bundled ? normalizedAppVersion : undefined,
      pruneTempFiles: !downloadActive,
      pruneChannel
    }).catch(() => {})
    activePrune = activePrune.then(() => pruneRun)

    if (binaryPresent) {
      setBunAotFallbackObserver((childRole, fallbackReason) => {
        if (disposed || circuitBreakerTripped) {
          return
        }
        fallbackCount += 1
        if (childRole !== 'daemon' && fallbackCount < FALLBACK_CIRCUIT_BREAKER_THRESHOLD) {
          return
        }
        circuitBreakerTripped = true
        const reason = `${childRole}_${fallbackReason}`
        void writeBunAotDisabledAfterFailureMarker(options.userDataPath, options.appVersion, reason)
        options.onAutoDisabled?.(reason)
      })
    }

    if (!binaryPresent) {
      scheduleSelfHealIfNeeded()
    }
  }

  const cancelPendingWork = (cancelOptions?: { autoOnly?: boolean }): void => {
    clearSelfHeal()
    prestageController?.abort()
    prestageController = null
    inFlightPrestageVersion = null
    options.manager.cancel(cancelOptions)
  }
  const revokeCliMarkers = (channel?: ReleaseAssetPolicyChannel): void => {
    void enqueueMarkerOp(() => revokeAllBunAotCliMarkers(options.userDataPath, channel))
  }
  const handleKillSwitch = (): void => {
    cancelPendingWork()
    revokeCliMarkers(releaseAssetPolicyChannelForAppVersion(options.appVersion) ?? undefined)
  }
  const resetCircuitBreaker = (): void => {
    circuitBreakerTripped = false
    fallbackCount = 0
  }
  const tripCircuitBreaker = (): void => {
    circuitBreakerTripped = true
    clearSelfHeal()
  }
  const dispose = (): void => {
    disposed = true
    setBunAotFallbackObserver(null)
    cancelPendingWork()
  }
  return {
    onBootInitialized,
    waitForPendingPrune: () => activePrune,
    prestageForUpdate,
    scheduleSelfHealIfNeeded,
    resetCircuitBreaker,
    tripCircuitBreaker,
    cancelPendingWork,
    revokeCliMarkers,
    handleKillSwitch,
    dispose
  }
}
