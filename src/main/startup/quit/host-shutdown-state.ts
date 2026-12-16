// Set synchronously once the host commits to shutting down (Electron will-quit, orcad shutdown admission).
let hostShuttingDown = false
// Reversible quit fence held during vetoable Electron before-quit until quit commits or aborts.
let hostQuitPending: PromiseWithResolvers<void> | null = null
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
}

export function isHostQuitPending(): boolean {
  return hostQuitPending !== null
}

/** Schedule interrupted work only if this quit attempt is vetoed. */
export function pendingHostQuitVeto(): Promise<void> | undefined {
  return hostQuitPending?.promise
}

export function markHostShuttingDown(): void {
  hostShuttingDown = true
}

export function isHostShuttingDown(): boolean {
  return hostShuttingDown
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
