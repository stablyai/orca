import type { Dirent } from 'node:fs'
import { access, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../shared/app-lifecycle/identity/app-version'
import { ORCA_DISABLE_BUN_AOT_RUNTIME_ENV } from '../../shared/runtime/desktop-bun-aot-runtime'
import { unrefTimer } from '../../shared/timers/unref-timer'
import { normalizeTagToVersion } from '../../shared/updater/release-channel'
import {
  bunAotRuntimeDownloadUrl,
  bunAotRuntimeInstallPath,
  downloadAndVerifyBunAotBinary,
  resolveBunAotTarget,
  syncBunAotCliMarker
} from './bun-aot-runtime-download'
import { BUN_AOT_STALL_TIMEOUT_MS, type BunAotRuntimeManager } from './bun-aot-runtime-manager'

const BOOT_SELF_HEAL_DELAY_MS = 15_000

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    // EPERM means the process exists under another user/permission boundary.
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM'
  }
}

/**
 * Finds `runtime/bun-aot/<version>` directories still pinned by a live detached terminal or
 * provider-relay daemon so pruning never unlinks `process.execPath` out from under it.
 * Fails closed (`unsafeToPrune: true`) if a pid-record swap/hold is mid-flight or unreadable.
 */
export async function findLiveDaemonPinnedBunAotVersions(
  userDataPath: string,
  isPidAlive: (pid: number) => boolean = defaultIsPidAlive
): Promise<{ pinned: Set<string>; unsafeToPrune: boolean }> {
  const pinned = new Set<string>()
  let unsafeToPrune = false
  const daemonDirs = [join(userDataPath, 'daemon'), join(userDataPath, 'daemon', 'relay')]

  await Promise.all(
    daemonDirs.map(async (dir) => {
      let files: string[]
      try {
        files = await readdir(dir)
      } catch {
        return
      }
      if (files.some((name) => name.includes('.swap-') || name.includes('.hold-'))) {
        unsafeToPrune = true
      }
      await Promise.all(
        files
          .filter((name) => name.endsWith('.pid'))
          .map(async (name) => {
            let parsed: unknown
            try {
              parsed = JSON.parse(await readFile(join(dir, name), 'utf8'))
            } catch {
              unsafeToPrune = true
              return
            }
            if (typeof parsed !== 'object' || parsed === null) {
              unsafeToPrune = true
              return
            }
            const pid = 'pid' in parsed && typeof parsed.pid === 'number' ? parsed.pid : null
            if (pid === null || pid <= 0 || !isPidAlive(pid)) {
              return
            }
            if ('appVersion' in parsed && typeof parsed.appVersion === 'string') {
              pinned.add(normalizeTagToVersion(parsed.appVersion))
            }
          })
      )
    })
  )
  return { pinned, unsafeToPrune }
}

/**
 * Keeps disk usage bounded to the active version, at most one newest pre-staged update, and any
 * version pinned by a live detached terminal/relay daemon; reclaims the rest (or the whole
 * directory when opted out and no live daemon pins a version).
 */
export async function pruneBunAotRuntimes(options: {
  userDataPath: string
  keepVersions: ReadonlySet<string>
  keepNewerThanVersion?: string
  pruneTempFiles?: boolean
  isPidAlive?: (pid: number) => boolean
}): Promise<void> {
  const rootDir = join(options.userDataPath, 'runtime', 'bun-aot')
  const { pinned, unsafeToPrune } = await findLiveDaemonPinnedBunAotVersions(
    options.userDataPath,
    options.isPidAlive
  )
  if (unsafeToPrune) {
    return
  }
  const keepSet = new Set<string>([...options.keepVersions, ...pinned])
  const keepNewerThan = options.keepNewerThanVersion

  if (keepSet.size === 0 && !keepNewerThan) {
    await rm(rootDir, { recursive: true, force: true }).catch(() => {})
    return
  }
  let entries: Dirent[]
  try {
    entries = await readdir(rootDir, { withFileTypes: true })
  } catch {
    return
  }

  // Keep only the single newest pre-staged update so repeated hourly pre-stages never accumulate.
  let newestStaged: string | null = null
  if (keepNewerThan) {
    for (const entry of entries) {
      if (isValidAppVersion(entry.name) && compareAppVersions(entry.name, keepNewerThan) > 0) {
        if (!newestStaged || compareAppVersions(entry.name, newestStaged) > 0) {
          newestStaged = entry.name
        }
      }
    }
    if (newestStaged) {
      keepSet.add(newestStaged)
    }
  }

  await Promise.all(
    entries.map(async (entry) => {
      const entryPath = join(rootDir, entry.name)
      if (!keepSet.has(entry.name)) {
        // Ignore EBUSY/EPERM on Windows if an older helper is still exiting; next boot removes it.
        await rm(entryPath, { recursive: true, force: true }).catch(() => {})
        return
      }
      if (options.pruneTempFiles && entry.isDirectory()) {
        const inner = await readdir(entryPath).catch((): string[] => [])
        await Promise.all(
          inner
            .filter((name) => name.endsWith('.download.tmp'))
            .map((name) => rm(join(entryPath, name), { force: true }).catch(() => {}))
        )
      }
    })
  )
}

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
  isEnabled: () => boolean
  manager: BunAotRuntimeManager
}): {
  onBootInitialized: (binaryPresent: boolean) => void
  prestageForUpdate: (nextVersion: string) => Promise<void>
  dispose: () => void
} {
  let prestageController: AbortController | null = null
  let inFlightPrestageVersion: string | null = null
  let selfHealTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const prestageForUpdate = async (rawNextVersion: string): Promise<void> => {
    const nextVersion = normalizeTagToVersion(rawNextVersion.trim())
    if (
      disposed ||
      !nextVersion ||
      !isValidAppVersion(nextVersion) ||
      nextVersion === normalizeTagToVersion(options.appVersion) ||
      !options.isEnabled() ||
      process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1'
    ) {
      return
    }
    if (inFlightPrestageVersion === nextVersion) {
      return
    }
    const target = resolveBunAotTarget()
    if (!target) {
      return
    }
    // Claim in-flight slot synchronously before awaiting pathExists to dedupe same-tick calls.
    prestageController?.abort()
    const controller = new AbortController()
    prestageController = controller
    inFlightPrestageVersion = nextVersion

    const installPath = bunAotRuntimeInstallPath(options.userDataPath, nextVersion)
    let stallTimer: ReturnType<typeof setTimeout> | null = null
    const clearStall = (): void => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer)
        stallTimer = null
      }
    }
    const armStall = (): void => {
      clearStall()
      stallTimer = setTimeout(() => controller.abort(), BUN_AOT_STALL_TIMEOUT_MS)
      unrefTimer(stallTimer)
    }
    try {
      if (await pathExists(installPath)) {
        await syncBunAotCliMarker({
          userDataPath: options.userDataPath,
          appVersion: nextVersion,
          enabled: options.isEnabled(),
          binaryPresent: true
        })
        return
      }
      if (controller.signal.aborted) {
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
      await syncBunAotCliMarker({
        userDataPath: options.userDataPath,
        appVersion: nextVersion,
        enabled: options.isEnabled(),
        binaryPresent: true
      })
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
    const normalizedAppVersion = normalizeTagToVersion(options.appVersion)
    void pruneBunAotRuntimes({
      userDataPath: options.userDataPath,
      keepVersions: enabled ? new Set([normalizedAppVersion]) : new Set(),
      keepNewerThanVersion: enabled ? normalizedAppVersion : undefined,
      pruneTempFiles: true
    })

    if (!enabled || binaryPresent || !resolveBunAotTarget()) {
      return
    }
    // Single quiet background download per session; takes effect cleanly on next restart.
    selfHealTimer = setTimeout(() => {
      selfHealTimer = null
      if (disposed || !options.isEnabled()) {
        return
      }
      void options.manager.install().catch(() => {})
    }, BOOT_SELF_HEAL_DELAY_MS)
    unrefTimer(selfHealTimer)
  }

  const dispose = (): void => {
    disposed = true
    if (selfHealTimer !== null) {
      clearTimeout(selfHealTimer)
      selfHealTimer = null
    }
    prestageController?.abort()
    prestageController = null
    inFlightPrestageVersion = null
    options.manager.cancel()
  }

  return { onBootInitialized, prestageForUpdate, dispose }
}
