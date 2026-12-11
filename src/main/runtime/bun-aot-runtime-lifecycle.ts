import type { Dirent } from 'node:fs'
import { access, readdir, readFile, rm } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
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
  resolveBunAotTarget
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

function extractBunAotVersionFromPath(rootDir: string, candidatePath: unknown): string | null {
  if (typeof candidatePath !== 'string' || candidatePath.length === 0) {
    return null
  }
  const rel = relative(rootDir, candidatePath)
  if (!rel || rel.startsWith('..') || rel.startsWith(sep)) {
    return null
  }
  const firstSegment = rel.split(/[\\/]/)[0]
  return firstSegment && firstSegment !== '.' && firstSegment !== '..' ? firstSegment : null
}

/**
 * Finds `runtime/bun-aot/<version>` directories still pinned by a live detached daemon so
 * pruning never unlinks `process.execPath` out from under an adopted daemon.
 */
export async function findLiveDaemonPinnedBunAotVersions(
  userDataPath: string,
  isPidAlive: (pid: number) => boolean = defaultIsPidAlive
): Promise<Set<string>> {
  const pinned = new Set<string>()
  const daemonDir = join(userDataPath, 'daemon')
  const bunAotRoot = join(userDataPath, 'runtime', 'bun-aot')
  let files: string[]
  try {
    files = await readdir(daemonDir)
  } catch {
    return pinned
  }
  await Promise.all(
    files
      .filter((name) => name.endsWith('.pid'))
      .map(async (name) => {
        let parsed: unknown
        try {
          parsed = JSON.parse(await readFile(join(daemonDir, name), 'utf8'))
        } catch {
          return
        }
        if (typeof parsed !== 'object' || parsed === null) {
          return
        }
        const pid = 'pid' in parsed && typeof parsed.pid === 'number' ? parsed.pid : null
        if (pid === null || pid <= 0 || !isPidAlive(pid)) {
          return
        }
        if ('appVersion' in parsed && typeof parsed.appVersion === 'string') {
          pinned.add(normalizeTagToVersion(parsed.appVersion))
        }
        if ('spawnerExecPath' in parsed) {
          const v = extractBunAotVersionFromPath(bunAotRoot, parsed.spawnerExecPath)
          if (v) {
            pinned.add(v)
          }
        }
        if ('entryPath' in parsed) {
          const v = extractBunAotVersionFromPath(bunAotRoot, parsed.entryPath)
          if (v) {
            pinned.add(v)
          }
        }
      })
  )
  return pinned
}

/**
 * Keeps disk usage bounded to the active version, any newer pre-staged update, and any version
 * pinned by a live detached daemon; reclaims the rest (or the whole directory when opted out
 * and no live daemon pins a version).
 */
export async function pruneBunAotRuntimes(options: {
  userDataPath: string
  keepVersions: ReadonlySet<string>
  keepNewerThanVersion?: string
  pruneTempFiles?: boolean
  isPidAlive?: (pid: number) => boolean
}): Promise<void> {
  const rootDir = join(options.userDataPath, 'runtime', 'bun-aot')
  const pinnedByLiveDaemon = await findLiveDaemonPinnedBunAotVersions(
    options.userDataPath,
    options.isPidAlive
  )
  const keepSet = new Set<string>([...options.keepVersions, ...pinnedByLiveDaemon])

  if (keepSet.size === 0 && !options.keepNewerThanVersion) {
    await rm(rootDir, { recursive: true, force: true }).catch(() => {})
    return
  }
  let entries: Dirent[]
  try {
    entries = await readdir(rootDir, { withFileTypes: true })
  } catch {
    return
  }
  await Promise.all(
    entries.map(async (entry) => {
      const entryPath = join(rootDir, entry.name)
      const isNewerStaged =
        Boolean(options.keepNewerThanVersion) &&
        isValidAppVersion(entry.name) &&
        compareAppVersions(entry.name, options.keepNewerThanVersion!) > 0
      if (!keepSet.has(entry.name) && !isNewerStaged) {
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
    if (inFlightPrestageVersion === nextVersion && prestageController) {
      return
    }
    const target = resolveBunAotTarget()
    if (!target) {
      return
    }
    const installPath = bunAotRuntimeInstallPath(options.userDataPath, nextVersion)
    if (await pathExists(installPath)) {
      return
    }
    prestageController?.abort()
    const controller = new AbortController()
    prestageController = controller
    inFlightPrestageVersion = nextVersion
    const url = bunAotRuntimeDownloadUrl(nextVersion, target.platform, target.arch)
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
    armStall()
    try {
      await downloadAndVerifyBunAotBinary({
        url,
        installPath,
        signal: controller.signal,
        onProgress: () => armStall(),
        onVerifying: () => armStall()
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
