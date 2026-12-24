import { access, readdir, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../shared/app-lifecycle/identity/app-version'
import { DAEMON_JIT_RUNTIME_NAME } from '../../shared/runtime/desktop-bun-aot-runtime'
import { unrefTimer } from '../../shared/timers/unref-timer'
import { normalizeTagToVersion } from '../../shared/updater/release-channel'
import { readProcessCommandLine } from '../daemon/endpoint/identity/daemon-process-inspection'
import { releaseAssetPolicyChannelForAppVersion } from '../remote-policies/release-asset-policy-live-update'
import {
  hasBunAotDisabledAfterFailureMarker,
  trackBunAotLifecycle,
  writeBunAotDisabledAfterFailureMarker
} from './bun-aot-runtime-boot'
import { resolveBunAotTarget, sanitizeBunAotTelemetryErrorCode } from './bun-aot-runtime-download'
import { findLiveDaemonPinnedBunAotVersions } from './bun-aot-runtime-prune'
import {
  daemonJitHelper,
  daemonJitSelection,
  onStagedBunAotPolicyFetched,
  setInstalledDaemonJitPath
} from './bun-aot-staged-rollout'
import {
  daemonJitDownloadUrl,
  daemonJitInstallPath,
  installDaemonJitRuntime,
  isCheckedDaemonJitRuntime,
  removeDaemonJitRuntime
} from './daemon-jit-download'

const QUIET_DELAY_MS = 15_000
const QUIET_JITTER_MS = 45_000

type DeliveryOptions = { userDataPath: string; appVersion: string }

let prestage: ((nextVersion: string) => Promise<void>) | null = null

export async function prestageDaemonJitRuntime(nextVersion: string): Promise<void> {
  await prestage?.(nextVersion)
}

const isPresent = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

/** Deletes files nobody will start again, except one that a live daemon still runs from. */
export async function removeUnselectedDaemonJitRuntimes(
  { userDataPath, appVersion }: DeliveryOptions,
  isUnselected: (version: string) => boolean
): Promise<void> {
  const root = dirname(dirname(daemonJitInstallPath(userDataPath, appVersion)))
  const channel = releaseAssetPolicyChannelForAppVersion(appVersion)
  const versions = await readdir(root).catch((): string[] => [])
  const candidates: string[] = []
  for (const version of versions) {
    const path = daemonJitInstallPath(userDataPath, version)
    if (
      isValidAppVersion(version) &&
      releaseAssetPolicyChannelForAppVersion(version) === channel &&
      isUnselected(version) &&
      (await isPresent(path))
    ) {
      candidates.push(path)
    }
  }
  if (candidates.length === 0) {
    return
  }
  const { livePids, unsafeToPrune } = await findLiveDaemonPinnedBunAotVersions(userDataPath)
  const commands = await Promise.all(
    livePids.map((pid) => readProcessCommandLine(pid, process.platform).catch(() => null))
  )
  if (unsafeToPrune || commands.some((command) => !command)) {
    return
  }
  for (const path of candidates) {
    const inFolder = join(basename(dirname(path)), DAEMON_JIT_RUNTIME_NAME)
    if (!commands.some((command) => command?.includes(inFolder))) {
      await removeDaemonJitRuntime(path).catch(() => {})
      await rmdir(dirname(path)).catch(() => {})
    }
  }
}

/** Fetches the JIT daemon only for installs its switch selects, away from startup. */
export function startDaemonJitDelivery(): void {
  const environment = getAppEnvironment()
  const userDataPath = environment.getPath('userData')
  const appVersion = environment.getVersion()
  const helper = daemonJitHelper()
  // Only Linux releases publish the file.
  if (process.platform !== 'linux' || !helper || !resolveBunAotTarget()) {
    return
  }
  const stop = new AbortController()
  const inFlight = new Map<string, Promise<void>>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let pendingVersion: string | null = null

  const install = async (version: string, isWanted: () => boolean): Promise<void> => {
    const installPath = daemonJitInstallPath(userDataPath, version)
    if (
      (await isCheckedDaemonJitRuntime(installPath)) ||
      (await hasBunAotDisabledAfterFailureMarker(userDataPath, version, helper)) ||
      !isWanted()
    ) {
      return
    }
    const startedAt = Date.now()
    try {
      const { downloadedBytes } = await installDaemonJitRuntime({
        url: daemonJitDownloadUrl(version),
        installPath,
        appVersion: version,
        signal: stop.signal,
        isWanted
      })
      trackBunAotLifecycle('download_succeeded', {
        component: 'daemon_jit',
        duration_ms: Date.now() - startedAt,
        bytes: downloadedBytes
      })
    } catch (error) {
      const code = sanitizeBunAotTelemetryErrorCode(error)
      if (code === 'aborted') {
        return
      }
      if (code === 'self_check_failed') {
        // It would fail the same way after every download of this version.
        await writeBunAotDisabledAfterFailureMarker(userDataPath, version, code, helper)
      }
      console.warn(`[daemon-jit] ${version} not installed: ${code}`)
      trackBunAotLifecycle('download_failed', {
        component: 'daemon_jit',
        duration_ms: Date.now() - startedAt,
        error_code: code
      })
    }
  }

  const installOnce = (version: string, isWanted: () => boolean): Promise<void> => {
    const running = inFlight.get(version)
    if (running) {
      return running
    }
    const next = install(version, isWanted).finally(() => inFlight.delete(version))
    inFlight.set(version, next)
    return next
  }

  /** The offered update's file may not be published yet, so it stays pending until installed. */
  const installPending = async (): Promise<void> => {
    const version = pendingVersion
    const isWanted = (): boolean => pendingVersion === version && daemonJitSelection() !== 'off'
    if (!version || !isWanted()) {
      return
    }
    await installOnce(version, isWanted)
    if (
      pendingVersion === version &&
      (await isCheckedDaemonJitRuntime(daemonJitInstallPath(userDataPath, version)))
    ) {
      pendingVersion = null
    }
  }

  const reconcile = async (): Promise<void> => {
    const current = normalizeTagToVersion(appVersion)
    const selection = daemonJitSelection()
    if (selection !== 'on') {
      await removeUnselectedDaemonJitRuntimes(
        { userDataPath, appVersion },
        (version) => selection === 'off' || version === current
      )
      return
    }
    // After an update the previous version's daemon kept its file; by now it has handed over.
    await removeUnselectedDaemonJitRuntimes(
      { userDataPath, appVersion },
      (version) => compareAppVersions(version, current) < 0
    )
    const installPath = daemonJitInstallPath(userDataPath, current)
    await installOnce(current, () => daemonJitSelection() === 'on')
    if (!stop.signal.aborted && (await isCheckedDaemonJitRuntime(installPath))) {
      setInstalledDaemonJitPath(installPath)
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
          .then(installPending)
          .catch(() => {})
      },
      QUIET_DELAY_MS + Math.floor(Math.random() * QUIET_JITTER_MS)
    )
    unrefTimer(timer)
  }

  schedule()
  // Each policy check also retries a download that failed or was not published yet.
  onStagedBunAotPolicyFetched(schedule)
  prestage = async (rawVersion) => {
    const version = normalizeTagToVersion(rawVersion.trim())
    const channel = releaseAssetPolicyChannelForAppVersion(appVersion)
    if (
      isValidAppVersion(version) &&
      channel !== null &&
      releaseAssetPolicyChannelForAppVersion(version) === channel &&
      version !== normalizeTagToVersion(appVersion)
    ) {
      pendingVersion = version
      await installPending()
    }
  }
  environment.onWillQuit(() => {
    stop.abort()
    clearTimeout(timer ?? undefined)
    onStagedBunAotPolicyFetched(null)
    prestage = null
  })
}
