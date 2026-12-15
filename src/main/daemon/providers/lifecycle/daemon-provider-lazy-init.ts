import {
  isHostShuttingDown,
  isHostStoppingOrShuttingDown
} from '../../../startup/quit/host-shutdown-state'
import { LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS } from '../../../startup/pty-startup/first-window-startup-services'
import { hasLiveOrUnprovenDaemonInDir } from '../../endpoint/publication/daemon-live-endpoint-scan'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { isHoldingForNewerProtocolDaemon } from '../routing/daemon-newer-protocol-hold'
import type { DaemonProvider } from './daemon-provider-routing'
import {
  acquireDeferredAdmissionFence,
  clearAbandonedDaemonSpawners,
  isDeferredAdmissionFenced,
  rememberAbandonedDaemonSpawner,
  shutdownAbandonedDaemonSpawners,
  waitForDeferredAdmissionFence
} from './daemon-provider-lazy-fences'

export { rememberAbandonedDaemonSpawner, shutdownAbandonedDaemonSpawners }

export type DeferredDaemonInitContext = {
  signal: AbortSignal
  shouldInstall: () => boolean
  shouldKillOnAbort: () => boolean
}
export type DeferredDaemonProviderInitializer = (ctx: DeferredDaemonInitContext) => Promise<void>
export type DaemonInitCancelReason = 'disconnect' | 'shutdown-kill'
export type DeferredDaemonInitResult =
  | { outcome: 'ready'; provider: DaemonProvider }
  | { outcome: 'canceled'; provider: null }
  | { outcome: 'failed'; provider: null }
  | { outcome: 'unavailable'; provider: null }

type ActiveAttempt = {
  abort: AbortController
  epoch: number
  settled: boolean
  killOnTeardown: boolean
  publicPromise: Promise<DeferredDaemonInitResult>
  voidPromise: Promise<void>
  workPromise: Promise<void>
  settlePublic: (result: DeferredDaemonInitResult) => void
}

const CANCEL_DRAIN_WAIT_MS = 2_000

let deferredInitializer: DeferredDaemonProviderInitializer | null = null
let manualRetryInitializer: DeferredDaemonProviderInitializer | null = null
let inFlightInit: ActiveAttempt | null = null
const drainingAttempts = new Set<ActiveAttempt>()
let lifecycleEpoch = 0
let initFailed = false

export const getDaemonLifecycleEpoch = (): number => lifecycleEpoch

/** Registers the lazy desktop daemon initializer when boot probes prove zero live daemon/PTY work. */
export function registerDeferredDaemonProviderInitializer(
  initializer: DeferredDaemonProviderInitializer
): void {
  lifecycleEpoch += 1
  if (inFlightInit) {
    const stale = inFlightInit
    inFlightInit = null
    stale.abort.abort('disconnect')
    if (!stale.settled) {
      stale.settled = true
      stale.settlePublic({ outcome: 'canceled', provider: null })
    }
  }
  deferredInitializer = initializer
  manualRetryInitializer = initializer
  initFailed = false
}

export function clearDeferredDaemonProviderInitializer(): void {
  deferredInitializer = null
  manualRetryInitializer = null
  initFailed = false
  clearAbandonedDaemonSpawners()
}

export const isDeferredDaemonInitPending = (hasInstalledProvider: boolean): boolean =>
  !hasInstalledProvider &&
  !initFailed &&
  !isHostShuttingDown() &&
  (deferredInitializer !== null || inFlightInit !== null)

/** True only when deferred init is stable-idle (not starting, not draining, not failed, not held). */
export const isDeferredDaemonIdleAndEligible = (hasInstalledProvider: boolean): boolean =>
  !hasInstalledProvider &&
  !initFailed &&
  !isHostStoppingOrShuttingDown() &&
  inFlightInit === null &&
  drainingAttempts.size === 0 &&
  deferredInitializer !== null &&
  !isHoldingForNewerProtocolDaemon()

export const canStartDeferredDaemonForManualRestart = (hasInstalledProvider: boolean): boolean =>
  !hasInstalledProvider &&
  !isHostStoppingOrShuttingDown() &&
  (deferredInitializer !== null || manualRetryInitializer !== null || inFlightInit !== null)

/** Stable promise reference while lazy init is actively running; never triggers a new launch. */
export const getInFlightDaemonProviderInit = (): Promise<void> | undefined =>
  inFlightInit?.voidPromise

/** Single-flight lazy daemon startup with explicit cancellation vs failure outcomes and fail-open timeout racing. */
export function ensureDeferredDaemonProviderInitializedWithOutcome(
  getInstalledProvider: () => DaemonProvider | null,
  options: { timeoutMs?: number } = {}
): Promise<DeferredDaemonInitResult> {
  const existing = getInstalledProvider()
  if (existing) {
    return Promise.resolve({ outcome: 'ready', provider: existing })
  }
  if (isHostStoppingOrShuttingDown()) {
    return Promise.resolve({ outcome: 'canceled', provider: null })
  }
  if (inFlightInit) {
    return inFlightInit.publicPromise
  }
  if (isDeferredAdmissionFenced()) {
    return waitForDeferredAdmissionFence().then(() =>
      ensureDeferredDaemonProviderInitializedWithOutcome(getInstalledProvider, options)
    )
  }
  if (!deferredInitializer) {
    return Promise.resolve({ outcome: initFailed ? 'failed' : 'unavailable', provider: null })
  }
  const initializer = deferredInitializer
  const epoch = lifecycleEpoch
  const abort = new AbortController()
  let settlePublic!: (result: DeferredDaemonInitResult) => void
  const publicPromise = new Promise<DeferredDaemonInitResult>((resolve) => {
    settlePublic = resolve
  })
  const attempt: ActiveAttempt = {
    abort,
    epoch,
    settled: false,
    killOnTeardown: false,
    publicPromise,
    voidPromise: publicPromise.then(() => undefined),
    workPromise: Promise.resolve(),
    settlePublic
  }
  const finishPublic = (result: DeferredDaemonInitResult): void => {
    if (attempt.settled) {
      return
    }
    attempt.settled = true
    clearTimeout(timeout)
    if (inFlightInit === attempt) {
      inFlightInit = null
    }
    if (result.outcome === 'failed' && epoch === lifecycleEpoch) {
      initFailed = true
      deferredInitializer = null
    }
    settlePublic(result)
  }
  const timeout = setTimeout(() => {
    abort.abort(new Error('daemon PTY provider lazy startup timed out'))
    finishPublic({ outcome: 'failed', provider: null })
  }, options.timeoutMs ?? LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS)
  timeout.unref?.()

  drainingAttempts.add(attempt)
  inFlightInit = attempt
  attempt.workPromise = (async (): Promise<void> => {
    try {
      await initializer({
        signal: abort.signal,
        shouldInstall: () =>
          attempt.epoch === lifecycleEpoch &&
          !abort.signal.aborted &&
          !isHostStoppingOrShuttingDown(),
        shouldKillOnAbort: () => attempt.killOnTeardown || abort.signal.reason === 'shutdown-kill'
      })
      const installed = getInstalledProvider()
      if (epoch !== lifecycleEpoch || isHostStoppingOrShuttingDown()) {
        finishPublic({ outcome: 'canceled', provider: null })
      } else {
        finishPublic(
          installed
            ? { outcome: 'ready', provider: installed }
            : { outcome: 'failed', provider: null }
        )
      }
    } catch {
      finishPublic({
        outcome: epoch !== lifecycleEpoch || isHostStoppingOrShuttingDown() ? 'canceled' : 'failed',
        provider: null
      })
    } finally {
      clearTimeout(timeout)
      if (inFlightInit === attempt) {
        inFlightInit = null
      }
      drainingAttempts.delete(attempt)
    }
  })()
  return publicPromise
}

export async function ensureDeferredDaemonProviderInitialized(
  getInstalledProvider: () => DaemonProvider | null,
  options?: { timeoutMs?: number }
): Promise<DaemonProvider | null> {
  return (await ensureDeferredDaemonProviderInitializedWithOutcome(getInstalledProvider, options))
    .provider
}

/** Explicit manual recovery path for Restart Daemon after a transient first-demand failure. */
export async function startDeferredDaemonProviderForManualRestart(
  getInstalledProvider: () => DaemonProvider | null
): Promise<DaemonProvider | null> {
  if (inFlightInit) {
    await inFlightInit.publicPromise
    return getInstalledProvider()
  }
  const existing = getInstalledProvider()
  if (existing) {
    return existing
  }
  const initializer = deferredInitializer ?? manualRetryInitializer
  if (!initializer || isHostStoppingOrShuttingDown()) {
    return null
  }
  deferredInitializer = initializer
  initFailed = false
  return ensureDeferredDaemonProviderInitialized(getInstalledProvider)
}

/** Aborts any in-flight lazy init, upgrades draining attempts on shutdown-kill, and drains boundedly. */
export async function cancelDeferredDaemonProviderInit(
  reason: DaemonInitCancelReason
): Promise<void> {
  lifecycleEpoch += 1
  deferredInitializer = null
  manualRetryInitializer = null
  const toDrain = [...drainingAttempts]
  if (inFlightInit) {
    const pending = inFlightInit
    inFlightInit = null
    if (reason === 'shutdown-kill') {
      pending.killOnTeardown = true
    }
    pending.abort.abort(reason)
    if (!pending.settled) {
      pending.settled = true
      pending.settlePublic({ outcome: 'canceled', provider: null })
    }
    if (!toDrain.includes(pending)) {
      toDrain.push(pending)
    }
  }
  if (reason === 'shutdown-kill') {
    for (const attempt of toDrain) {
      attempt.killOnTeardown = true
    }
  }
  if (toDrain.length > 0) {
    await Promise.race([
      Promise.allSettled(toDrain.map((attempt) => attempt.workPromise)),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, CANCEL_DRAIN_WAIT_MS)
        timer.unref?.()
      })
    ])
  }
  if (reason === 'shutdown-kill') {
    await shutdownAbandonedDaemonSpawners()
  }
}

/**
 * Fences new deferred admissions, awaits any active start, and proves stable idle state plus
 * zero live/unproven daemon endpoints on disk and zero in-process fallback PTYs.
 */
export async function isDeferredDaemonProvenEmpty(
  hasInstalledProvider: () => boolean,
  hasInProcessSessions: () => boolean
): Promise<boolean> {
  if (hasInstalledProvider()) {
    return false
  }
  if (inFlightInit) {
    await inFlightInit.voidPromise
    if (hasInstalledProvider()) {
      return false
    }
  }
  const release = acquireDeferredAdmissionFence()
  try {
    if (!isDeferredDaemonIdleAndEligible(hasInstalledProvider()) || hasInProcessSessions()) {
      return false
    }
    if (await hasLiveOrUnprovenDaemonInDir(getDaemonRuntimeDirPath())) {
      return false
    }
    return isDeferredDaemonIdleAndEligible(hasInstalledProvider()) && !hasInProcessSessions()
  } catch {
    return false
  } finally {
    release()
  }
}
