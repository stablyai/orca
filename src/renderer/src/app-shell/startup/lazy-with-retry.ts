import { createLazyMount, type LazyMount } from './lazy-mount'
import {
  createElement,
  lazy,
  useState,
  type ComponentProps,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode
} from 'react'

import {
  clearChunkReloadGuard,
  isKnownDynamicImportFailure,
  markChunkReloadAttempted,
  markChunkRestartAttempted,
  readChunkReloadGuardState,
  readChunkRestartGuardState,
  recordReloadBreadcrumb
} from './lazy-chunk-recovery-guards'
import {
  isInstalledBundleReplaced,
  RELOAD_SETTLE_GRACE_MS,
  requestInstalledBundleRestart,
  requestLazyChunkRecoveryReload,
  type LazyChunkRecoveryAttemptOutcome
} from './lazy-chunk-recovery-reload'

/** React.lazy caches rejected imports permanently; retry transient failures, then request a guarded restart-prepared reload so stale/corrupt chunks can recover before the boundary. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirror React.lazy's own ComponentType<any> constraint so every existing call site type-checks unchanged.
type AnyComponent = ComponentType<any>

type LazyFactory<T extends AnyComponent> = () => Promise<{ default: T }>

export type LazyWithRetryOptions = {
  retries?: number
  baseDelayMs?: number
  /** Names the call site on the reload breadcrumbs and on LazyChunkLoadError; never control flow. */
  reloadKey?: string
  /** Asked just before a reload is requested; false contains the failure instead, so a caller
   *  that no longer needs the chunk cannot reload the window. Omitted, recovery always may run. */
  canRecover?: () => boolean
}

export class LazyChunkLoadError extends Error {
  /** Which lazy call site failed; carried on the error so reports name it without a breadcrumb. */
  readonly reloadKey: string

  constructor(cause: unknown, reloadKey = 'unknown') {
    super('Lazy chunk load failed after reload recovery was exhausted')
    this.name = 'LazyChunkLoadError'
    this.reloadKey = reloadKey
    ;(this as { cause?: unknown }).cause = cause
  }
}

export function isLazyChunkLoadError(error: unknown): error is LazyChunkLoadError {
  return error instanceof LazyChunkLoadError
}

const DEFAULT_RETRIES = 2
const DEFAULT_BASE_DELAY_MS = 250

type InFlightRestartResult = {
  outcome: LazyChunkRecoveryAttemptOutcome | 'not-replaced'
  bundleReplaced: boolean
}

// A per-document cap prevents repeated vetoes from creating a reload loop.
const MAX_RELOAD_REQUESTS_PER_DOCUMENT = 2
let reloadRequestsThisDocument = 0
// Settles once the in-flight request has unwound its guard and budget; a landed reload never settles it.
let inFlightReload: Promise<LazyChunkRecoveryAttemptOutcome> | null = null
let inFlightRestart: Promise<InFlightRestartResult> | null = null

function waitForInFlightRecovery<T>(pending: Promise<T>): Promise<T | 'wait-expired'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'wait-expired'>((resolve) => {
    timer = setTimeout(() => resolve('wait-expired'), RELOAD_SETTLE_GRACE_MS)
  })
  return Promise.race([pending, expired]).finally(() => clearTimeout(timer))
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Recovery is spent, so name the failure in the one way the boundary can contain. */
function containedChunkFailure(
  lastError: unknown,
  reloadKey: string,
  bundleReplaced = false
): unknown {
  return bundleReplaced || isKnownDynamicImportFailure(lastError)
    ? new LazyChunkLoadError(lastError, reloadKey)
    : lastError
}

async function isBundleReplacedForFailureContainment(lastError: unknown): Promise<boolean> {
  return (
    typeof window !== 'undefined' &&
    !isKnownDynamicImportFailure(lastError) &&
    (await isInstalledBundleReplaced(window))
  )
}

function claimRestartAttempt(onClaimed?: () => void): boolean {
  if (readChunkRestartGuardState() !== 'available' || !markChunkRestartAttempted()) {
    return false
  }
  onClaimed?.()
  return true
}

async function recoverWithRestartWhenReloadExhausted(
  lastError: unknown,
  reloadKey: string,
  failureMessage: string,
  canRecover?: () => boolean
): Promise<'retry' | boolean> {
  const pendingRestart = inFlightRestart
  if (pendingRestart) {
    const settled = await waitForInFlightRecovery(pendingRestart)
    if (
      settled !== 'wait-expired' &&
      settled.outcome === 'recovery-withdrawn' &&
      canRecover?.() !== false
    ) {
      return 'retry'
    }
    if (settled === 'wait-expired') {
      recordReloadBreadcrumb('lazy_chunk_reload_vetoed', reloadKey, failureMessage, settled)
      return isBundleReplacedForFailureContainment(lastError)
    }
    return settled.bundleReplaced
  }

  if (readChunkRestartGuardState() !== 'available') {
    return isBundleReplacedForFailureContainment(lastError)
  }

  let settleInFlightRestart: (result: InFlightRestartResult) => void = () => undefined
  inFlightRestart = new Promise((resolve) => {
    settleInFlightRestart = resolve
  })
  let bundleReplaced = false
  let outcome: InFlightRestartResult['outcome'] = 'not-replaced'
  try {
    bundleReplaced = await isInstalledBundleReplaced(window)
    if (bundleReplaced) {
      let markedRestartAttempt = false
      outcome = await requestInstalledBundleRestart(window, canRecover, {
        beforeRestart: () =>
          claimRestartAttempt(() => {
            markedRestartAttempt = true
            recordReloadBreadcrumb('lazy_chunk_reload', reloadKey, failureMessage)
          })
      })
      if (markedRestartAttempt) {
        recordReloadBreadcrumb('lazy_chunk_reload_vetoed', reloadKey, failureMessage, outcome)
      }
    }
  } finally {
    inFlightRestart = null
    settleInFlightRestart({ outcome, bundleReplaced })
  }
  return bundleReplaced
}

/** Retry and reload recovery for any chunk, such as a module of IPC handlers rather than a component. */
export async function loadChunkWithRetry<T>(
  factory: () => Promise<T>,
  options: LazyWithRetryOptions = {}
): Promise<T> {
  const retries = options.retries ?? DEFAULT_RETRIES
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS

  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await factory()
    } catch (error) {
      lastError = error
      if (attempt < retries) {
        // Exponential backoff absorbs transient fetch hiccups (HTTP / relay / SSH).
        await wait(baseDelayMs * 2 ** attempt)
      }
    }
  }

  const reloadKey = options.reloadKey ?? 'unknown'
  const failureMessage = lastError instanceof Error ? lastError.message : String(lastError)
  const reloadGuardState = readChunkReloadGuardState()

  if (options.canRecover?.() === false) {
    const bundleReplaced = await isBundleReplacedForFailureContainment(lastError)
    // Leave the guard untouched so a later caller that still needs a chunk keeps its one recovery.
    throw containedChunkFailure(lastError, reloadKey, bundleReplaced)
  }

  if (
    typeof window !== 'undefined' &&
    reloadGuardState === 'not-attempted' &&
    reloadRequestsThisDocument < MAX_RELOAD_REQUESTS_PER_DOCUMENT &&
    readChunkRestartGuardState() === 'available'
  ) {
    if (!markChunkReloadAttempted()) {
      // No recovery was attempted, so keep normal reporting rather than containing.
      throw lastError
    }
    reloadRequestsThisDocument += 1
    let settleInFlightReload: (outcome: LazyChunkRecoveryAttemptOutcome) => void = () => undefined
    inFlightReload = new Promise((resolve) => {
      settleInFlightReload = resolve
    })
    recordReloadBreadcrumb('lazy_chunk_reload', reloadKey, failureMessage)
    let outcome: LazyChunkRecoveryAttemptOutcome = 'request-failed'
    let bundleReplaced = false
    try {
      // A landed reload tears down this document before the promise settles.
      outcome = await requestLazyChunkRecoveryReload(window, undefined, options.canRecover, {
        onBundleReplaced: () => {
          bundleReplaced = true
        },
        beforeRestart: () => claimRestartAttempt()
      })
      if (outcome === 'recovery-withdrawn') {
        // Nothing navigated, so a later caller that still needs a chunk keeps this attempt.
        reloadRequestsThisDocument -= 1
      }
    } finally {
      inFlightReload = null
      clearChunkReloadGuard()
      recordReloadBreadcrumb('lazy_chunk_reload_vetoed', reloadKey, failureMessage, outcome)
      // Released only now, so a waiting failure sees the cleared guard and refunded budget.
      settleInFlightReload(outcome)
    }
    // This was the document’s final recovery for the chunk even if reload was refused or never navigated.
    throw containedChunkFailure(lastError, reloadKey, bundleReplaced)
  }

  if (reloadGuardState === 'reload-not-landed') {
    const pendingReload = inFlightReload
    const bundleReplaced = await isBundleReplacedForFailureContainment(lastError)
    if (pendingReload && (bundleReplaced || isKnownDynamicImportFailure(lastError))) {
      // Only the in-flight request may clear its guard. Wait on it while the caller still holds its
      // need: a landed reload replaces this document, and a withdrawn one leaves this failure its own try.
      const settled = await waitForInFlightRecovery(pendingReload)
      if (settled === 'recovery-withdrawn' && options.canRecover?.() !== false) {
        return loadChunkWithRetry(factory, options)
      }
      if (settled === 'wait-expired') {
        recordReloadBreadcrumb('lazy_chunk_reload_vetoed', reloadKey, failureMessage, settled)
      }
    } else if (bundleReplaced || isKnownDynamicImportFailure(lastError)) {
      // Record the veto before the ring can evict it; the failure is then contained.
      clearChunkReloadGuard()
      recordReloadBreadcrumb(
        'lazy_chunk_reload_vetoed',
        reloadKey,
        failureMessage,
        'guard-not-landed'
      )
    }
    throw containedChunkFailure(lastError, reloadKey, bundleReplaced)
  }

  if (
    typeof window !== 'undefined' &&
    (reloadGuardState === 'reload-landed' || reloadGuardState === 'not-attempted')
  ) {
    const recovery = await recoverWithRestartWhenReloadExhausted(
      lastError,
      reloadKey,
      failureMessage,
      options.canRecover
    )
    if (recovery === 'retry') {
      return loadChunkWithRetry(factory, options)
    }
    throw containedChunkFailure(lastError, reloadKey, recovery)
  }

  // Without window/storage, no recovery was attempted; retain normal error reporting.
  throw lastError
}

export const loadLazyWithRetry: <T extends AnyComponent>(
  ...args: Parameters<typeof loadChunkWithRetry<{ default: T }>>
) => Promise<{ default: T }> = loadChunkWithRetry

export function lazyWithRetry<T extends AnyComponent>(
  factory: LazyFactory<T>,
  options?: LazyWithRetryOptions
): LazyExoticComponent<T> {
  return lazy(() => loadLazyWithRetry(factory, options))
}

export type PreloadableLazyComponent<T extends AnyComponent> = ComponentType<ComponentProps<T>> & {
  /** Loads the chunk ahead of first render; failures stay silent so the real render owns recovery. */
  preload: () => void
  /** Returns true synchronously once the module has resolved into this loader's cache. */
  isLoaded: () => boolean
  /** Owns Suspense and releases reload recovery when this consumer goes away. */
  WithFallback: LazyMount<T>
  /** Shares the in-flight module load; rejects on failure so callers never confuse failure with readiness. */
  load: {
    (canRecover: () => boolean): Promise<T>
    (): Promise<T>
  }
}

/** Preload resolved modules directly so first render avoids React.lazy’s new Suspense reveal delay (up to 300ms). */
export function lazyWithPreload<T extends AnyComponent>(
  factory: LazyFactory<T>,
  options?: LazyWithRetryOptions
): PreloadableLazyComponent<T> {
  let loaded: T | null = null
  let pending: Promise<{ default: T }> | null = null
  const loadModule = (): Promise<{ default: T }> => {
    if (loaded) {
      return Promise.resolve({ default: loaded })
    }
    if (!pending) {
      pending = factory()
        .then((module) => {
          loaded ??= module.default
          return module
        })
        .catch((error: unknown) => {
          pending = null
          throw error
        })
    }
    return pending
  }
  const LazyComponent = lazyWithRetry(loadModule, options)
  function PreloadableComponent(props: ComponentProps<T>): ReactNode {
    // Pin element type per mount or resolution mid-life would remount the subtree.
    const [Component] = useState(() => loaded ?? LazyComponent)
    return createElement(Component, props)
  }
  PreloadableComponent.isLoaded = (): boolean => loaded !== null
  const load = (canRecover?: () => boolean): Promise<{ default: T }> =>
    loadLazyWithRetry(loadModule, {
      ...options,
      canRecover: () => canRecover?.() !== false && options?.canRecover?.() !== false
    })
  PreloadableComponent.WithFallback = createLazyMount(() => loaded, load)
  PreloadableComponent.load = (canRecover?: () => boolean): Promise<T> =>
    load(canRecover).then((module) => module.default)
  PreloadableComponent.preload = (): void => {
    if (loaded) {
      return
    }
    void loadModule().catch(() => undefined)
  }
  return PreloadableComponent
}
