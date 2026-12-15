import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS } from '../../../startup/pty-startup/first-window-startup-services'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { isHoldingForNewerProtocolDaemon } from '../routing/daemon-newer-protocol-hold'
import { mayUnaskedDaemonRunSessions } from '../routing/daemon-unlisted-session'
import type { DaemonProvider } from './daemon-provider-routing'

export type DeferredDaemonProviderInitializer = (signal: AbortSignal) => Promise<void>
export type DaemonInitCancelReason = 'disconnect' | 'shutdown-kill'

let deferredInitializer: DeferredDaemonProviderInitializer | null = null
let inFlightInit: {
  promise: Promise<DaemonProvider | null>
  voidPromise: Promise<void>
  abort: AbortController
  epoch: number
} | null = null
let lifecycleEpoch = 0
let initFailed = false

/** Registers the lazy desktop daemon initializer when boot probes prove zero live daemon/PTY work. */
export function registerDeferredDaemonProviderInitializer(
  initializer: DeferredDaemonProviderInitializer
): void {
  lifecycleEpoch += 1
  if (inFlightInit) {
    inFlightInit.abort.abort('disconnect')
    inFlightInit = null
  }
  deferredInitializer = initializer
  initFailed = false
}

export function clearDeferredDaemonProviderInitializer(): void {
  deferredInitializer = null
  initFailed = false
}

export function isDeferredDaemonInitPending(hasInstalledProvider: boolean): boolean {
  return (
    !hasInstalledProvider &&
    !initFailed &&
    !isHostShuttingDown() &&
    (deferredInitializer !== null || inFlightInit !== null)
  )
}

/** Stable promise reference while lazy init is actively running; never triggers a new launch. */
export function getInFlightDaemonProviderInit(): Promise<void> | undefined {
  return inFlightInit?.voidPromise
}

/** Single-flight lazy daemon startup; returns null without spawning once failed or shutting down. */
export function ensureDeferredDaemonProviderInitialized(
  getInstalledProvider: () => DaemonProvider | null
): Promise<DaemonProvider | null> {
  const existing = getInstalledProvider()
  if (existing) {
    return Promise.resolve(existing)
  }
  if (inFlightInit) {
    return inFlightInit.promise
  }
  if (!deferredInitializer || isHostShuttingDown()) {
    return Promise.resolve(null)
  }
  const initializer = deferredInitializer
  const epoch = lifecycleEpoch
  const abort = new AbortController()
  let settled = false
  const timeout = setTimeout(() => {
    if (!settled) {
      abort.abort(new Error('daemon PTY provider lazy startup timed out'))
    }
  }, LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS)
  timeout.unref?.()

  const clearIfCurrent = (): void => {
    if (inFlightInit?.abort === abort) {
      inFlightInit = null
    }
  }
  const promise: Promise<DaemonProvider | null> = (async (): Promise<DaemonProvider | null> => {
    try {
      await initializer(abort.signal)
      const installed = getInstalledProvider()
      if (epoch !== lifecycleEpoch || isHostShuttingDown()) {
        return null
      }
      if (!installed) {
        initFailed = true
        deferredInitializer = null
      }
      return installed
    } catch {
      if (epoch === lifecycleEpoch) {
        initFailed = true
        deferredInitializer = null
      }
      return null
    } finally {
      settled = true
      clearTimeout(timeout)
      clearIfCurrent()
    }
  })()
  const voidPromise = promise.then(() => undefined)
  inFlightInit = { promise, voidPromise, abort, epoch }
  return promise
}

/** Aborts any in-flight lazy init and prevents future spawns during quit or full shutdown. */
export async function cancelDeferredDaemonProviderInit(
  reason: DaemonInitCancelReason
): Promise<void> {
  lifecycleEpoch += 1
  deferredInitializer = null
  const pending = inFlightInit
  if (!pending) {
    return
  }
  pending.abort.abort(reason)
  await pending.promise.catch(() => {})
}

/** True when daemon init is still deferred and no external daemon generation is running on disk. */
export async function isDeferredDaemonProvenEmpty(hasInstalledProvider: boolean): Promise<boolean> {
  if (!isDeferredDaemonInitPending(hasInstalledProvider) || isHoldingForNewerProtocolDaemon()) {
    return false
  }
  try {
    return !(await mayUnaskedDaemonRunSessions(getDaemonRuntimeDirPath(), new Set(), {
      missingDirIsEmpty: true,
      everyProtocol: true
    }))
  } catch {
    return false
  }
}
