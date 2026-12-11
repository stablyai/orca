import type { Dirent } from 'node:fs'
import { access, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import {
  ORCA_DISABLE_BUN_AOT_RUNTIME_ENV,
  setInstalledBunAotRuntimePath
} from '../../shared/runtime/desktop-bun-aot-runtime'
import { unrefTimer } from '../../shared/timers/unref-timer'
import {
  bunAotRuntimeDownloadUrl,
  bunAotRuntimeInstallPath,
  downloadAndVerifyBunAotBinary,
  resolveBunAotTarget
} from './bun-aot-runtime-download'
import type { BunAotRuntimeManager } from './bun-aot-runtime-manager'

const BOOT_SELF_HEAL_DELAY_MS = 15_000

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * Keeps disk usage bounded to at most the active version (plus any staged update) when enabled,
 * or reclaims the entire `runtime/bun-aot` directory when opted out.
 */
export async function pruneBunAotRuntimes(options: {
  userDataPath: string
  keepVersions: ReadonlySet<string>
  pruneTempFiles?: boolean
}): Promise<void> {
  const rootDir = join(options.userDataPath, 'runtime', 'bun-aot')
  if (options.keepVersions.size === 0) {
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
      if (!options.keepVersions.has(entry.name)) {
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
  let prestagedVersion: string | null = null
  let selfHealTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const prestageForUpdate = async (nextVersion: string): Promise<void> => {
    if (
      disposed ||
      !nextVersion ||
      nextVersion === options.appVersion ||
      !options.isEnabled() ||
      process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1'
    ) {
      return
    }
    const target = resolveBunAotTarget()
    if (!target) {
      return
    }
    const installPath = bunAotRuntimeInstallPath(options.userDataPath, nextVersion)
    if (await pathExists(installPath)) {
      prestagedVersion = nextVersion
      return
    }
    prestageController?.abort()
    const controller = new AbortController()
    prestageController = controller
    const url = bunAotRuntimeDownloadUrl(nextVersion, target.platform, target.arch)
    try {
      await downloadAndVerifyBunAotBinary({
        url,
        installPath,
        signal: controller.signal,
        onProgress: () => {},
        onVerifying: () => {}
      })
      if (!controller.signal.aborted && prestageController === controller) {
        prestagedVersion = nextVersion
      }
    } catch {
      // Best-effort pre-stage; boot self-heal handles recovery if offline or unavailable.
    } finally {
      if (prestageController === controller) {
        prestageController = null
      }
    }
  }

  const onBootInitialized = (binaryPresent: boolean): void => {
    if (disposed) {
      return
    }
    const enabled = options.isEnabled() && process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] !== '1'
    const keepVersions = new Set<string>()
    if (enabled) {
      keepVersions.add(options.appVersion)
      if (prestagedVersion) {
        keepVersions.add(prestagedVersion)
      }
    }
    void pruneBunAotRuntimes({
      userDataPath: options.userDataPath,
      keepVersions,
      pruneTempFiles: true
    })

    if (!enabled || binaryPresent || !resolveBunAotTarget()) {
      return
    }
    // Single quiet background download attempt per session after startup settles.
    selfHealTimer = setTimeout(() => {
      selfHealTimer = null
      if (disposed || !options.isEnabled()) {
        return
      }
      void options.manager
        .install()
        .then((status) => {
          if (!disposed && status.state === 'ready' && status.binaryPath && options.isEnabled()) {
            setInstalledBunAotRuntimePath(status.binaryPath)
          }
        })
        .catch(() => {})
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
    options.manager.cancel()
  }

  return { onBootInitialized, prestageForUpdate, dispose }
}
