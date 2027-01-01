import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { ORCA_DISABLE_BUN_AOT_RUNTIME_ENV } from '#shared/runtime/desktop-bun-aot-runtime'
import { unrefTimer } from '#shared/timers/unref-timer'
import { normalizeTagToVersion } from '#shared/updater/release-channel'
import {
  isMacDaemonJitUsable,
  onMacDaemonJitUsable
} from '../daemon/executable-host/macos/macos-daemon-jit-usability'
import { noteMacDaemonJitUse } from '../daemon/executable-host/macos/macos-stable-daemon-launch'
import { releaseAssetPolicyChannelForAppVersion } from '../remote-policies/release-asset-policy-live-update'
import {
  hasBunAotDisabledAfterFailureMarker,
  trackBunAotLifecycle,
  writeBunAotDisabledAfterFailureMarker
} from './bun-aot-runtime-boot'
import { resolveBunAotTarget, sanitizeBunAotTelemetryErrorCode } from './bun-aot-runtime-download'
import {
  daemonJitHelper,
  daemonJitSelection,
  onStagedBunAotPolicyFetched,
  setInstalledDaemonJitPath
} from './bun-aot-staged-rollout'
import { daemonJitDownloadUrl } from './daemon-jit-download'
import {
  countUnfinishedDaemonJitCheck,
  findReadyDaemonJitRuntime,
  forgetKeptDaemonJit,
  hasUnfinishedDaemonJitCheck,
  installDaemonJitVersion,
  prepareDaemonJitFallback,
  removeUnusedDaemonJitRuntimes
} from './daemon-jit-store'
import { isUnfinishedCheck, MAX_UNFINISHED_CHECKS } from './daemon-jit-unfinished-check'

const QUIET_DELAY_MS = 15_000
const QUIET_JITTER_MS = 45_000
const MINUTE_MS = 60_000
/** The file appears some minutes after its release does. Past the last wait, the next app start tries again. */
export const DAEMON_JIT_RETRY_DELAYS_MS = [10, 30, 90, 240].map((minutes) => minutes * MINUTE_MS)
/** A slow Mac's check may take minutes, so a repeated one stays clear of the user's start. */
const REPEATED_CHECK_DELAY_MS = 10 * MINUTE_MS
/** These would fail the same way after every download of the version. */
const PERMANENT_FAILURES: ReadonlySet<string> = new Set(['self_check_failed', 'signature_invalid'])

let deliverNow: (() => Promise<void>) | null = null

/** Fetches this version's file without the quiet delay, for a restart the user is about to make. */
export async function deliverDaemonJitNow(): Promise<void> {
  // Normally the first terminal shows that this Mac can use it, and the user may not have opened one yet.
  if (daemonJitHelper()) {
    noteMacDaemonJitUse({ macosLoginSessionWatch: true })
  }
  // A start with the setting off begins delivery only later.
  if (!deliverNow && getAppEnvironment().isPackaged()) {
    startDaemonJitDelivery()
  }
  await deliverNow?.()
}

let prestage: ((nextVersion: string) => Promise<void>) | null = null

export async function prestageDaemonJitRuntime(nextVersion: string): Promise<void> {
  await prestage?.(nextVersion)
}

async function wasLastCheck(
  userDataPath: string,
  version: string,
  error: unknown
): Promise<boolean> {
  const checks = await countUnfinishedDaemonJitCheck(userDataPath, version).catch(() => 1)
  console.warn(
    `[daemon-jit] ${version}: check ${checks} of ${MAX_UNFINISHED_CHECKS} ran out of time`,
    error
  )
  return checks >= MAX_UNFINISHED_CHECKS
}

/** Fetches the JIT daemon only for installs its switch selects, away from startup. */
export function startDaemonJitDelivery(): void {
  // A temporary override must not delete downloads that the next launch can use.
  if (deliverNow || process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1') {
    return
  }
  const environment = getAppEnvironment()
  const userDataPath = environment.getPath('userData')
  const appVersion = environment.getVersion()
  const current = normalizeTagToVersion(appVersion)
  const helper = daemonJitHelper()
  // Elsewhere the daemon runs on the bundled `orca-runtime`.
  if (process.platform !== 'darwin' || !helper || !resolveBunAotTarget()) {
    return
  }
  const stop = new AbortController()
  const inFlight = new Map<string, Promise<void>>()
  const failures = new Map<string, number>()
  /** Their check ran out of time; one check per app start is enough. */
  const waitingForNextStart = new Set<string>()
  const repeatedChecksDue = new Set<string>()
  const retries = new Map<string, ReturnType<typeof setTimeout>>()
  let nextVersion: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  /** A failure of the running version says nothing about the next one. */
  const isWanted = (version: string): boolean =>
    isMacDaemonJitUsable() &&
    (version === current
      ? daemonJitSelection() === 'on'
      : version === nextVersion && daemonJitSelection() !== 'off')

  const retryLater = (version: string): void => {
    const failed = failures.get(version) ?? 0
    failures.set(version, failed + 1)
    const delay = DAEMON_JIT_RETRY_DELAYS_MS[failed]
    if (delay !== undefined) {
      installIn(delay, version)
    }
  }

  const installIn = (delay: number, version: string): void => {
    if (stop.signal.aborted) {
      return
    }
    const retry = setTimeout(() => {
      retries.delete(version)
      void installOnce(version).then(prepareFallback)
    }, delay)
    unrefTimer(retry)
    retries.set(version, retry)
  }

  const install = async (version: string): Promise<void> => {
    if (
      !isWanted(version) ||
      (await findReadyDaemonJitRuntime(userDataPath, version)) ||
      (await hasBunAotDisabledAfterFailureMarker(userDataPath, version, helper))
    ) {
      return
    }
    if (
      !repeatedChecksDue.has(version) &&
      (await hasUnfinishedDaemonJitCheck(userDataPath, version))
    ) {
      repeatedChecksDue.add(version)
      installIn(REPEATED_CHECK_DELAY_MS, version)
      return
    }
    const startedAt = Date.now()
    try {
      const { downloadedBytes } = await installDaemonJitVersion(userDataPath, {
        url: daemonJitDownloadUrl(version),
        appVersion: version,
        signal: stop.signal,
        isWanted: () => isWanted(version)
      })
      await forgetKeptDaemonJit(userDataPath, version).catch(() => {})
      trackBunAotLifecycle('download_succeeded', {
        component: 'daemon_jit',
        duration_ms: Date.now() - startedAt,
        bytes: downloadedBytes
      })
    } catch (error) {
      let code = sanitizeBunAotTelemetryErrorCode(error)
      if (code === 'aborted') {
        return
      }
      let isPermanent = PERMANENT_FAILURES.has(code)
      if (isUnfinishedCheck(error)) {
        waitingForNextStart.add(version)
        isPermanent = await wasLastCheck(userDataPath, version, error)
        code = isPermanent ? `${code}_gave_up` : code
      }
      if (!failures.has(version) || isPermanent || waitingForNextStart.has(version)) {
        console.warn(`[daemon-jit] ${version} not installed: ${code}`)
        trackBunAotLifecycle('download_failed', {
          component: 'daemon_jit',
          duration_ms: Date.now() - startedAt,
          error_code: code
        })
      }
      if (isPermanent) {
        await writeBunAotDisabledAfterFailureMarker(userDataPath, version, code, helper)
        // Without the marker (full disk) the count must still end the next start's check for good.
        if (await hasBunAotDisabledAfterFailureMarker(userDataPath, version, helper)) {
          await forgetKeptDaemonJit(userDataPath, version).catch(() => {})
        }
      } else if (!waitingForNextStart.has(version)) {
        retryLater(version)
      }
    }
  }

  const installOnce = (version: string): Promise<void> => {
    const running = inFlight.get(version)
    if (running) {
      return running
    }
    // Its own retry timer decides when a failed version is tried again.
    if (
      retries.has(version) ||
      waitingForNextStart.has(version) ||
      (failures.get(version) ?? 0) > DAEMON_JIT_RETRY_DELAYS_MS.length ||
      stop.signal.aborted
    ) {
      return Promise.resolve()
    }
    const next = install(version)
      .then(async () => {
        if (version !== current || !isWanted(version)) {
          return
        }
        const path = await findReadyDaemonJitRuntime(userDataPath, version)
        // A check cut short by quitting must not replace what the next start selected.
        if (!stop.signal.aborted) {
          setInstalledDaemonJitPath(path)
        }
      })
      .catch(() => {})
      .finally(() => inFlight.delete(version))
    inFlight.set(version, next)
    return next
  }

  const removeUnused = (): Promise<void> =>
    removeUnusedDaemonJitRuntimes({ userDataPath, appVersion }, daemonJitSelection()).catch(
      () => {}
    )

  const prepareFallback = async (): Promise<void> => {
    if (!isWanted(current) || !(await findReadyDaemonJitRuntime(userDataPath, current))) {
      return
    }
    await prepareDaemonJitFallback({ userDataPath, appVersion }, stop.signal).catch(
      (error: unknown) => {
        if (!stop.signal.aborted) {
          console.warn('[daemon-jit] No Node copy ready for a fallback', error)
        }
      }
    )
  }

  const reconcile = async (): Promise<void> => {
    await removeUnused()
    if (isWanted(current)) {
      await installOnce(current)
      await prepareFallback()
    }
    // The switch may have selected this install only after the update began downloading.
    if (nextVersion && isWanted(nextVersion)) {
      await installOnce(nextVersion)
    }
  }

  const schedule = (): void => {
    if (timer || stop.signal.aborted) {
      return
    }
    timer = setTimeout(
      () => {
        timer = null
        void reconcile()
      },
      QUIET_DELAY_MS + Math.floor(Math.random() * QUIET_JITTER_MS)
    )
    unrefTimer(timer)
  }

  deliverNow = async () => {
    if (isWanted(current)) {
      await installOnce(current)
      // Only a failed Bun start needs it, so the restart does not wait.
      void prepareFallback()
    }
  }
  schedule()
  onStagedBunAotPolicyFetched(schedule)
  onMacDaemonJitUsable(schedule)
  prestage = async (rawVersion) => {
    const version = normalizeTagToVersion(rawVersion.trim())
    const channel = releaseAssetPolicyChannelForAppVersion(appVersion)
    if (
      isValidAppVersion(version) &&
      channel !== null &&
      releaseAssetPolicyChannelForAppVersion(version) === channel &&
      version !== current
    ) {
      nextVersion = version
      if (isWanted(version)) {
        await installOnce(version)
        await removeUnused()
      }
    }
  }
  environment.onWillQuit(() => {
    stop.abort()
    clearTimeout(timer ?? undefined)
    for (const retry of retries.values()) {
      clearTimeout(retry)
    }
    onStagedBunAotPolicyFetched(null)
    onMacDaemonJitUsable(null)
    prestage = null
    deliverNow = null
  })
}
