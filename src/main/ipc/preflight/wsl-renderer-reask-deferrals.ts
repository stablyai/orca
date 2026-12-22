import { broadcastToAllWindows, hasShownVisibleWindow } from '../../host/full-window-broadcast-port'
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
 * reader is a no-op and does not revive it; the wait still drains on any list that sees the distro
 * run: window focus (at most once a minute), another Orca read, or the user's Retry.
 */
export const RENDERER_REASK_POLL_LIFETIME_MS = 30 * 60_000

/** Lower-cased distros something could still show a re-read for; null when that is unknown. */
export type WslDistrosInUse = () => ReadonlySet<string> | null

export type WslRendererReaskDelegate = (distro: string, key: string) => void | Promise<void>
export type WslDistroRunningListener = (distro: string) => void

let reaskDelegate: WslRendererReaskDelegate | null = null
let onDistroRunningBeforeBroadcast: WslDistroRunningListener | null = null
let suppressBeforeBroadcast = false

/** Delegates WSL renderer re-ask waits to a host owner (Electron main in backend mode). */
export function setWslRendererReaskDelegate(delegate: WslRendererReaskDelegate | null): void {
  reaskDelegate = delegate
}

/** Backend mode only: tells the backend a waited distro now runs before windows re-read it. */
export function setWslDistroRunningBeforeBroadcast(
  listener: WslDistroRunningListener | null
): void {
  onDistroRunningBeforeBroadcast = listener
}

/** Drains main's waits for a backend-reported wake without echoing running back to the backend. */
export function withoutWslDistroRunningBeforeBroadcast<T>(fn: () => T): T {
  suppressBeforeBroadcast = true
  try {
    return fn()
  } finally {
    suppressBeforeBroadcast = false
  }
}

type RendererReask = {
  distro: string
  registeredAt: number
  cancel: () => void
  /** Once it no longer names the distro (e.g. its last project was removed), the wait is dropped. */
  inUse?: WslDistrosInUse
}

// Keyed by distro and the deferral key, the same identity the gate keeps one task under.
const reasks = new Map<string, RendererReask>()
const pendingBroadcasts = new Set<string>()

function broadcastWslDistroRunning(distro: string): void {
  // Several re-asks for one distro drain together: one signal makes every renderer re-read once.
  const key = distro.trim().toLowerCase()
  if (pendingBroadcasts.has(key)) {
    return
  }
  pendingBroadcasts.add(key)
  const notifyBackend = !suppressBeforeBroadcast
  queueMicrotask(() => {
    pendingBroadcasts.delete(key)
    if (notifyBackend) {
      onDistroRunningBeforeBroadcast?.(distro)
    }
    broadcastToAllWindows(PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, distro)
  })
}

function drop(id: string): void {
  reasks.get(id)?.cancel()
  reasks.delete(id)
}

function readInUse(read: WslDistrosInUse): ReadonlySet<string> | null {
  try {
    return read()
  } catch {
    // Unknown keeps the wait: dropping it would leave a renderer saying "not running".
    return null
  }
}

/** Drops re-asks nothing could show any more; the poll and window focus run it before listing. */
export async function pruneUnwantedReasks(): Promise<void> {
  // One index per source per pass, however many re-asks share it (STA-25106).
  const inUse = new Map<WslDistrosInUse, ReadonlySet<string> | null>()
  for (const [id, reask] of reasks) {
    if (!reask.inUse) {
      continue
    }
    if (!inUse.has(reask.inUse)) {
      inUse.set(reask.inUse, readInUse(reask.inUse))
    }
    const used = inUse.get(reask.inUse)
    if (used && !used.has(reask.distro.trim().toLowerCase())) {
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

const rendererReaskRecheck = {
  prune: pruneUnwantedReasks,
  hasDeferredWork: () =>
    [...reasks.values()].some(
      (reask) => Date.now() - reask.registeredAt < RENDERER_REASK_POLL_LIFETIME_MS
    ),
  canProbe: hasShownVisibleWindow,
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
  options: { inUse?: WslDistrosInUse } = {}
): void {
  if (reaskDelegate) {
    void Promise.resolve(reaskDelegate(distro, key)).catch(() => {})
    return
  }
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
  reasks.set(id, { distro, registeredAt: Date.now(), cancel, inUse: options.inUse })
  // A distro started outside Orca is seen by no Orca probe; look again while renderers wait.
  armWslDeferredRunningRecheck(rendererReaskRecheck, distro)
}

/** A refusal for a distro the registry no longer lists will never run again: nothing to wait for. */
export async function broadcastWhenRegisteredWslDistroRuns(
  distro: string,
  key: string,
  options: { inUse?: WslDistrosInUse } = {}
): Promise<void> {
  if (reaskDelegate) {
    await Promise.resolve(reaskDelegate(distro, key)).catch(() => {})
    return
  }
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
