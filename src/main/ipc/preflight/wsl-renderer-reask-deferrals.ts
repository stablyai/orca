import { BrowserWindow } from 'electron'
import { isHiddenHelperContents } from '../../browser/hidden-helper-window'
import { hasMainWindowBeenShown } from '../../window/visibility/main-window-visibility'
import {
  deferUntilWslDistroRunning,
  readConfirmedRunningWslDistros
} from '../../wsl/discovery/wsl-background-distro-gate'
import {
  armWslDeferredRunningRecheck,
  forgetWslDeferredRecheckDistro
} from '../../wsl/discovery/wsl-deferred-running-recheck'
import { isWslDistroKnownUnregistered } from '../../wsl/discovery/wsl-distro-registration-check'

export const PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL = 'preflight:wslDistroRunning'
/** Prefix of every deferral that tells renderers a distro runs, so they re-ask what it refused. */
export const RENDERER_REASK_DEFERRAL_PREFIX = 'renderer-reask:'
/**
 * After this long the poll stops serving a re-ask. A repeat refusal from the same distro and
 * reader is a no-op and does not revive it; window focus, a different reader or distro, or the
 * user's Retry (which may start the distro) still bring a check back.
 */
export const RENDERER_REASK_POLL_LIFETIME_MS = 30 * 60_000

type RendererReask = {
  distro: string
  registeredAt: number
  cancel: () => void
  /** False once nothing could show the re-read (e.g. the distro's last project was removed). */
  stillWanted?: (distro: string) => boolean
}

// Keyed by distro and the deferral key, the same identity the gate keeps one task under.
const reasks = new Map<string, RendererReask>()
const pendingBroadcasts = new Set<string>()

function broadcastWslDistroRunning(distro: string): void {
  // Several re-asks for one distro drain together: one signal makes every renderer re-read once.
  if (pendingBroadcasts.has(distro)) {
    return
  }
  pendingBroadcasts.add(distro)
  queueMicrotask(() => {
    pendingBroadcasts.delete(distro)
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
  })
}

function drop(id: string): void {
  reasks.get(id)?.cancel()
  reasks.delete(id)
}

async function pruneUnwantedReasks(): Promise<void> {
  for (const [id, reask] of reasks) {
    if (reask.stillWanted && !reask.stillWanted(reask.distro)) {
      drop(id)
    }
  }
  // One shared registry read (reg.exe, never boots a distro) answers every distro.
  for (const distro of new Set([...reasks.values()].map((reask) => reask.distro))) {
    if (await isWslDistroKnownUnregistered(distro)) {
      for (const [id, reask] of reasks) {
        if (reask.distro === distro) {
          drop(id)
        }
      }
    }
  }
}

// Only a window the user can see: a hidden helper, or an app window never shown (a background
// launch), is not one, even where Windows reports it visible.
function anyWindowVisible(): boolean {
  return (
    hasMainWindowBeenShown() &&
    BrowserWindow.getAllWindows().some(
      (window) =>
        !window.isDestroyed() &&
        !isHiddenHelperContents(window.webContents) &&
        window.isVisible() &&
        !window.isMinimized()
    )
  )
}

const rendererReaskRecheck = {
  prune: pruneUnwantedReasks,
  hasDeferredWork: () =>
    [...reasks.values()].some(
      (reask) => Date.now() - reask.registeredAt < RENDERER_REASK_POLL_LIFETIME_MS
    ),
  canProbe: anyWindowVisible,
  // Lists running distros (never boots one); a confirmed list drains the deferrals it names.
  probe: () => readConfirmedRunningWslDistros()
}

function reaskId(distro: string, key: string): string {
  return `${distro.trim().toLowerCase()}\0${RENDERER_REASK_DEFERRAL_PREFIX}${key}`
}

/** Tells renderers once `distro` runs, so they re-ask a background read it refused (E9). */
export function broadcastWhenWslDistroRunning(
  distro: string,
  key: string,
  options: { stillWanted?: (distro: string) => boolean } = {}
): void {
  const deferralKey = `${RENDERER_REASK_DEFERRAL_PREFIX}${key}`
  const id = reaskId(distro, key)
  if (reasks.has(id)) {
    // A repeat refusal (e.g. Git status's safety poll) is the same wait: it keeps the first
    // registration's age and the recheck's backoff, so neither the lifetime nor the cadence resets.
    return
  }
  const cancel = deferUntilWslDistroRunning(distro, deferralKey, () => {
    reasks.delete(id)
    forgetWslDeferredRecheckDistro(distro)
    broadcastWslDistroRunning(distro)
  })
  reasks.set(id, { distro, registeredAt: Date.now(), cancel, stillWanted: options.stillWanted })
  // A distro started outside Orca is seen by no Orca probe; look again while renderers wait.
  armWslDeferredRunningRecheck(rendererReaskRecheck, distro)
}

/** A refusal for a distro the registry no longer lists will never run again: nothing to wait for. */
export async function broadcastWhenRegisteredWslDistroRuns(
  distro: string,
  key: string,
  options: { stillWanted?: (distro: string) => boolean } = {}
): Promise<void> {
  // A repeat refusal is the same wait: skip the registry read (reg.exe) it would otherwise cost.
  if (reasks.has(reaskId(distro, key)) || (await isWslDistroKnownUnregistered(distro))) {
    return
  }
  broadcastWhenWslDistroRunning(distro, key, options)
}

/** For tests: forget every re-ask without broadcasting. */
export function resetRendererReasksForTests(): void {
  for (const id of reasks.keys()) {
    drop(id)
  }
}
