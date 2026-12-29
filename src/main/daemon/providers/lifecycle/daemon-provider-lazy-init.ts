import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isHostShuttingDown, isHostStoppingOrShuttingDown } from '../../../host/host-shutdown-state'
import { DaemonStartError } from '../../launch/daemon-start-error'
import { LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS } from '../../launch/local-pty-startup-timeout'
import { isHoldingForNewerProtocolDaemon } from '../routing/daemon-newer-protocol-hold'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonProvider } from './daemon-provider-routing'
import { expireDeferredDaemonPreview } from './daemon-deferred-preview'
import { settledDaemonRestart } from './daemon-restart-state'
import {
  beginFullDaemonSpawnersShutdown,
  clearAbandonedDaemonSpawners,
  getFullDaemonShutdownSeq,
  isDeferredAdmissionFenced,
  registerActiveStartupSpawner,
  rememberAbandonedDaemonSpawner,
  waitForDeferredAdmissionFence,
  wakeDeferredAdmissionWaiters
} from './daemon-provider-lazy-fences'

export { getFullDaemonShutdownSeq, registerActiveStartupSpawner, rememberAbandonedDaemonSpawner }

export type DeferredDaemonInitContext = {
  signal: AbortSignal
  manualRestart: boolean
  /** The daemon the user agreed to replace, when it still runs. */
  restartOwner?: DaemonEndpointIdentity
  shouldInstall: () => boolean
  shouldKillOnAbort: () => boolean
  /** Ends the launch timeout as soon as the provider commits, before post-install reconciliation runs. */
  onCommitted: () => void
}
export type DeferredDaemonProviderInitializer = (ctx: DeferredDaemonInitContext) => Promise<void>
export type DaemonInitCancelReason = 'disconnect' | 'shutdown-kill'
export type DeferredDaemonInitResult =
  | { outcome: 'ready'; provider: DaemonProvider }
  | { outcome: 'canceled'; provider: null }
  | { outcome: 'failed'; provider: null; error?: unknown }
  | { outcome: 'unavailable'; provider: null }

type ActiveAttempt = {
  abort: AbortController
  settled: boolean
  killOnTeardown: boolean
  publicPromise: Promise<DeferredDaemonInitResult>
  voidPromise: Promise<void>
  workPromise: Promise<void>
  finishPublic: (result: DeferredDaemonInitResult) => void
}

const CANCEL_DRAIN_WAIT_MS = 2_000
const MANUAL_RETRY_DRAIN_WAIT_MS = 10_000

let deferredInitializer: DeferredDaemonProviderInitializer | null = null
let deferredOnTimeout: ((error: Error) => void) | null = null
let inFlightInit: ActiveAttempt | null = null
const drainingAttempts = new Set<ActiveAttempt>()
let failedStartupLaunch: Promise<unknown> | null = null
let lifecycleEpoch = 0
let initFailed = false

export const getDaemonLifecycleEpoch = (): number => lifecycleEpoch
export const hasDeferredDaemonInitFailed = (): boolean => initFailed

/** Registers the lazy desktop daemon initializer when boot probes prove zero live daemon/PTY work. */
export function registerDeferredDaemonProviderInitializer(
  initializer: DeferredDaemonProviderInitializer,
  options: {
    onTimeout?: (error: Error) => void
    /** A failed startup launch: only a manual restart retries, once this has settled. */
    failedLaunch?: Promise<unknown>
  } = {}
): void {
  lifecycleEpoch += 1
  expireDeferredDaemonPreview()
  if (inFlightInit) {
    const stale = inFlightInit
    stale.finishPublic({ outcome: 'canceled', provider: null })
    stale.abort.abort('disconnect')
  }
  deferredInitializer = initializer
  deferredOnTimeout = options.onTimeout ?? null
  const { failedLaunch } = options
  initFailed = failedLaunch !== undefined
  if (failedLaunch) {
    failedStartupLaunch = failedLaunch
    const settle = (): void => {
      if (failedStartupLaunch === failedLaunch) {
        failedStartupLaunch = null
      }
    }
    void failedLaunch.then(settle, settle)
  }
}

export function clearDeferredDaemonProviderInitializer(): void {
  deferredInitializer = null
  deferredOnTimeout = null
  initFailed = false
  clearAbandonedDaemonSpawners()
}

export const isDeferredDaemonInitPending = (hasInstalledProvider: boolean): boolean =>
  !hasInstalledProvider &&
  !initFailed &&
  !isHostShuttingDown() &&
  (deferredInitializer !== null || inFlightInit !== null)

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
  (deferredInitializer !== null || inFlightInit !== null)

export const getInFlightDaemonProviderInit = (): Promise<void> | undefined =>
  inFlightInit?.voidPromise

/** Waits boundedly for any draining timed-out/aborted initializers to settle before manual retry. */
export async function waitForDrainingDaemonInits(
  timeoutMs = MANUAL_RETRY_DRAIN_WAIT_MS
): Promise<boolean> {
  const isDrained = (): boolean => drainingAttempts.size === 0 && failedStartupLaunch === null
  if (isDrained()) {
    return true
  }
  const pending: Promise<unknown>[] = [...drainingAttempts].map((attempt) => attempt.workPromise)
  if (failedStartupLaunch) {
    pending.push(failedStartupLaunch)
  }
  const drained = Promise.allSettled(pending).then(isDrained)
  return withTimeout(drained, timeoutMs, false)
}

/** Single-flight lazy daemon startup with cancellable admission waiting and fail-open timeout racing. */
export const ensureDeferredDaemonProviderInitializedWithOutcome = (
  getInstalledProvider: () => DaemonProvider | null,
  options: { timeoutMs?: number } = {}
): Promise<DeferredDaemonInitResult> =>
  startOrJoinDeferredInit(
    getInstalledProvider,
    performance.now() + (options.timeoutMs ?? LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS)
  )

function startOrJoinDeferredInit(
  getInstalledProvider: () => DaemonProvider | null,
  deadlineMs: number,
  manualRestart = false,
  restartOwner?: DaemonEndpointIdentity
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
  // During restart preparation a racing shell or relay must not start an unchecked candidate.
  const restart = manualRestart ? undefined : settledDaemonRestart()
  if (restart || isDeferredAdmissionFenced()) {
    const waitEpoch = lifecycleEpoch
    const remainingMs = Math.max(0, deadlineMs - performance.now())
    if (remainingMs === 0) {
      return Promise.resolve({ outcome: 'failed', provider: null })
    }
    const wait = restart
      ? withTimeout(restart, remainingMs, undefined)
      : waitForDeferredAdmissionFence(remainingMs)
    return wait.then(() => {
      if (isHostStoppingOrShuttingDown() || waitEpoch !== lifecycleEpoch) {
        return { outcome: 'canceled' as const, provider: null }
      }
      if (performance.now() >= deadlineMs && (restart || isDeferredAdmissionFenced())) {
        return { outcome: 'failed' as const, provider: null }
      }
      return startOrJoinDeferredInit(getInstalledProvider, deadlineMs, manualRestart, restartOwner)
    })
  }
  if (!deferredInitializer || initFailed) {
    return Promise.resolve({ outcome: initFailed ? 'failed' : 'unavailable', provider: null })
  }
  const initializer = deferredInitializer
  const onTimeout = deferredOnTimeout
  const epoch = lifecycleEpoch
  const abort = new AbortController()
  let rejectedForQuit = false
  const { promise: publicPromise, resolve: settlePublic } =
    Promise.withResolvers<DeferredDaemonInitResult>()
  const attempt: ActiveAttempt = {
    abort,
    settled: false,
    killOnTeardown: false,
    publicPromise,
    voidPromise: publicPromise.then(() => undefined),
    workPromise: Promise.resolve(),
    finishPublic: () => {}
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
    if (result.outcome !== 'ready' && epoch === lifecycleEpoch) {
      expireDeferredDaemonPreview()
      initFailed = result.outcome === 'failed'
    }
    settlePublic(result)
  }
  attempt.finishPublic = finishPublic
  const remainingMs = Math.max(1, deadlineMs - performance.now())
  const timeout = setTimeout(() => {
    if (attempt.settled) {
      return
    }
    if (rejectedForQuit || epoch !== lifecycleEpoch || isHostStoppingOrShuttingDown()) {
      finishPublic({ outcome: 'canceled', provider: null })
      abort.abort('disconnect')
      return
    }
    const error = new DaemonStartError(
      'startup_timeout',
      'daemon PTY provider lazy startup timed out'
    )
    finishPublic({ outcome: 'failed', provider: null, error })
    abort.abort(error)
    onTimeout?.(error)
  }, remainingMs)
  timeout.unref?.()

  drainingAttempts.add(attempt)
  inFlightInit = attempt
  attempt.workPromise = (async (): Promise<void> => {
    try {
      await initializer({
        signal: abort.signal,
        manualRestart,
        restartOwner,
        shouldInstall: () => {
          if (isHostStoppingOrShuttingDown()) {
            rejectedForQuit = true
            finishPublic({ outcome: 'canceled', provider: null })
            return false
          }
          return !rejectedForQuit && epoch === lifecycleEpoch && !abort.signal.aborted
        },
        shouldKillOnAbort: () => attempt.killOnTeardown || abort.signal.reason === 'shutdown-kill',
        onCommitted: () => {
          const installed = getInstalledProvider()
          if (installed) {
            finishPublic({ outcome: 'ready', provider: installed })
          }
        }
      })
      const installed = getInstalledProvider()
      const canceled = rejectedForQuit || epoch !== lifecycleEpoch || isHostStoppingOrShuttingDown()
      finishPublic(
        canceled
          ? { outcome: 'canceled', provider: null }
          : installed
            ? { outcome: 'ready', provider: installed }
            : { outcome: 'failed', provider: null }
      )
    } catch (error) {
      finishPublic(
        rejectedForQuit || epoch !== lifecycleEpoch || isHostStoppingOrShuttingDown()
          ? { outcome: 'canceled', provider: null }
          : { outcome: 'failed', provider: null, error }
      )
    } finally {
      drainingAttempts.delete(attempt)
    }
  })()
  return publicPromise
}

export const ensureDeferredDaemonProviderInitialized = async (
  getInstalledProvider: () => DaemonProvider | null,
  options?: { timeoutMs?: number }
): Promise<DaemonProvider | null> =>
  (await ensureDeferredDaemonProviderInitializedWithOutcome(getInstalledProvider, options)).provider

/** Explicit manual recovery path for Restart Daemon after a transient first-demand failure. */
export async function startDeferredDaemonProviderForManualRestart(
  getInstalledProvider: () => DaemonProvider | null,
  restartOwner?: DaemonEndpointIdentity
): Promise<DaemonProvider | null> {
  await inFlightInit?.publicPromise
  if (!(await waitForDrainingDaemonInits())) {
    throw new Error('Previous terminal daemon startup is still stopping; try again in a moment')
  }
  const existing = getInstalledProvider()
  if (existing) {
    return existing
  }
  if (!deferredInitializer || isHostStoppingOrShuttingDown()) {
    return null
  }
  initFailed = false
  const deadline = performance.now() + LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS
  const result = await startOrJoinDeferredInit(getInstalledProvider, deadline, true, restartOwner)
  if (result.outcome === 'failed' && result.error) {
    throw result.error
  }
  return result.provider
}

/** Aborts in-flight lazy init, upgrades draining attempts & tracked spawners on shutdown-kill, and wakes waiters. */
export async function cancelDeferredDaemonProviderInit(
  reason: DaemonInitCancelReason
): Promise<void> {
  lifecycleEpoch += 1
  expireDeferredDaemonPreview()
  deferredInitializer = null
  deferredOnTimeout = null
  const isKill = reason === 'shutdown-kill'
  const spawnersShutdown = isKill ? beginFullDaemonSpawnersShutdown() : Promise.resolve()
  const toDrain = [...drainingAttempts]
  if (inFlightInit) {
    const pending = inFlightInit
    pending.killOnTeardown ||= isKill
    pending.finishPublic({ outcome: 'canceled', provider: null })
    pending.abort.abort(reason)
  }
  if (isKill) {
    for (const attempt of toDrain) {
      attempt.killOnTeardown = true
    }
  }
  wakeDeferredAdmissionWaiters()
  const drainTasks: Promise<unknown>[] = [
    ...toDrain.map((attempt) => attempt.workPromise),
    ...(isKill ? [spawnersShutdown] : [])
  ]
  if (drainTasks.length > 0) {
    await withTimeout(Promise.allSettled(drainTasks), CANCEL_DRAIN_WAIT_MS, undefined)
  }
}
