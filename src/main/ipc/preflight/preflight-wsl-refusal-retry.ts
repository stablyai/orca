import { BrowserWindow } from 'electron'
import {
  deferUntilWslDistroRunning,
  hasWslDistroWorkDeferred,
  readConfirmedRunningWslDistros
} from '../../wsl/discovery/wsl-background-distro-gate'
import { armWslDeferredRunningRecheck } from '../../wsl/discovery/wsl-deferred-running-recheck'
import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../../wsl/filesystem/wsl-unc-access-gate'

export const PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL = 'preflight:wslDistroRunning'
const RETRY_KEY = 'preflight-refused'
/** Prefix of every deferral that tells renderers a distro runs, so they re-ask what it refused. */
export const RENDERER_REASK_DEFERRAL_PREFIX = 'renderer-reask:'

const rendererReaskRecheck = {
  hasDeferredWork: () => hasWslDistroWorkDeferred([RENDERER_REASK_DEFERRAL_PREFIX]),
  // Lists running distros (never boots one); a confirmed list drains the deferrals it names.
  probe: () => readConfirmedRunningWslDistros()
}

function broadcastWslDistroRunning(distro: string): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, distro)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}

/** Tells renderers once `distro` runs, so they re-ask a background read it refused (E9). */
export function broadcastWhenWslDistroRunning(distro: string, key: string): void {
  deferUntilWslDistroRunning(distro, `${RENDERER_REASK_DEFERRAL_PREFIX}${key}`, () =>
    broadcastWslDistroRunning(distro)
  )
  // A distro started outside Orca is seen by no Orca probe; look again while renderers wait.
  armWslDeferredRunningRecheck(rendererReaskRecheck)
}

/** A background read a stopped distro refused: renderers hear once it runs, so they re-ask (E9). */
export function broadcastWhenRefusedWslDistroRuns(error: unknown): void {
  if (error instanceof WslDistroStoppedError || error instanceof WslDistroUnverifiableError) {
    broadcastWhenWslDistroRunning(error.distro, RETRY_KEY)
  }
}

/** A refused background check is deferred, not done: renderers re-ask once the distro runs (E9). */
export async function deferRefusedPreflight<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    broadcastWhenRefusedWslDistroRuns(error)
    throw error
  }
}
