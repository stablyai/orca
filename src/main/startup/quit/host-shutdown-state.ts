import { awaitWithinDeadline } from '../../../shared/concurrency/promise-timeout-fallback'

// Set synchronously once the host commits to shutting down (Electron will-quit, orcad shutdown admission).
let hostShuttingDown = false
const shutdownListeners = new Set<() => void>()
// Reversible quit fence held during vetoable Electron before-quit until quit commits or aborts.
let hostQuitPending: PromiseWithResolvers<void> | null = null
let completeQuitRequested = false
let completeQuitConfirmation: Promise<boolean> | undefined
let chosenCompleteQuit: boolean | undefined
// Permanent terminal admission latch once uninstall cleanup is confirmed and committed.
let hostUninstallFenced = false
// Temporary refcounted fence held while uninstall revalidates live targets before commit.
let hostUninstallValidation: (PromiseWithResolvers<void> & { count: number }) | null = null
let launchController = new AbortController()
const launches = new Set<Promise<unknown>>()

export function getHostDaemonLaunchSignal(): AbortSignal {
  return launchController.signal
}

export async function runHostDaemonLaunch<T>(
  launch: (signal: AbortSignal) => Promise<T>,
  attempt?: AbortSignal
): Promise<T> {
  const signal = attempt
    ? AbortSignal.any([launchController.signal, attempt])
    : launchController.signal
  signal.throwIfAborted()
  return trackHostLaunch(launch(signal))
}

export async function trackHostLaunch<T>(work: Promise<T>): Promise<T> {
  launches.add(work)
  try {
    return await work
  } finally {
    launches.delete(work)
  }
}

export async function drainHostLaunches(): Promise<void> {
  await Promise.allSettled(launches)
}

export function markHostQuitPending(): void {
  hostQuitPending ??= Promise.withResolvers<void>()
}

export function clearHostQuitPending(): void {
  hostQuitPending?.resolve()
  hostQuitPending = null
  completeQuitRequested = false
  completeQuitConfirmation = undefined
  chosenCompleteQuit = undefined
}

export function confirmCompleteQuit(check: () => Promise<boolean>): Promise<boolean> {
  if (chosenCompleteQuit !== undefined) {
    return Promise.resolve(false)
  }
  const pending = Promise.resolve()
    .then(check)
    .then((confirmed) => {
      if (completeQuitConfirmation !== pending || chosenCompleteQuit !== undefined) {
        return false
      }
      completeQuitConfirmation = undefined
      completeQuitRequested ||= confirmed
      return confirmed
    })
  completeQuitConfirmation = pending
  return pending
}

export async function chooseCompleteQuit(deadlineAt: number): Promise<boolean> {
  while (completeQuitConfirmation && !completeQuitRequested) {
    const pending = completeQuitConfirmation
    if (!(await awaitWithinDeadline(pending, deadlineAt, Date.now)).ok) {
      break
    }
  }
  return (chosenCompleteQuit ??= completeQuitRequested)
}

export function clearDeferredCompleteQuit(): void {
  if (!hostQuitPending && !hostShuttingDown) {
    completeQuitRequested = false
    completeQuitConfirmation = undefined
  }
}

export function isHostQuitPending(): boolean {
  return hostQuitPending !== null
}

/** Schedule interrupted work only if this quit attempt is vetoed. */
export function pendingHostQuitVeto(): Promise<void> | undefined {
  return hostQuitPending?.promise
}

export function markHostShuttingDown(): void {
  if (hostShuttingDown) {
    return
  }
  hostShuttingDown = true
  const listeners = [...shutdownListeners]
  shutdownListeners.clear()
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Shutdown cleanup callbacks stay best-effort so one failure cannot skip later fences.
    }
  }
}

export function isHostShuttingDown(): boolean {
  return hostShuttingDown
}

/** Runs synchronously when the host commits to shutting down (or immediately if already shutting down). */
export function onHostShutdown(listener: () => void): () => void {
  if (hostShuttingDown) {
    listener()
    return () => {}
  }
  shutdownListeners.add(listener)
  return () => {
    shutdownListeners.delete(listener)
  }
}

export function markHostUninstallFenced(): void {
  hostUninstallFenced = true
}

export function isHostUninstallFenced(): boolean {
  return hostUninstallFenced || hostUninstallValidation !== null
}

export function pendingHostUninstallValidation(): Promise<void> | undefined {
  return hostUninstallValidation?.promise
}

export function assertProviderSpawnAllowed(): void {
  if (isHostUninstallFenced()) {
    throw new Error('Provider startup canceled during uninstall')
  }
}

export function acquireHostUninstallValidationFence(): () => void {
  const validation = (hostUninstallValidation ??= { ...Promise.withResolvers<void>(), count: 0 })
  validation.count += 1
  launchController.abort(new Error('Daemon startup canceled during uninstall'))
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    validation.count -= 1
    if (validation.count === 0) {
      hostUninstallValidation = null
      if (!hostUninstallFenced) {
        launchController = new AbortController()
      }
      validation.resolve()
    }
  }
}

export function isHostStoppingOrShuttingDown(): boolean {
  return hostShuttingDown || isHostQuitPending() || isHostUninstallFenced()
}
