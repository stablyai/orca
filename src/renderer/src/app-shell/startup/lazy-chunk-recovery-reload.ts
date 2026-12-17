import { prepareRendererForAppRestart } from '../../../../shared/app-lifecycle/shutdown/renderer-restart-preparation'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import {
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_APP_RESTART_STARTED_EVENT
} from '../../../../shared/updater/updater-renderer-events'
import {
  isKnownDynamicImportFailure,
  markChunkRestartAttempted,
  readChunkRestartGuardState,
  recordReloadBreadcrumb
} from './lazy-chunk-recovery-guards'

// Bare reloads are vetoed by dirty tabs; restart preparation backs them up first.

export type LazyChunkRecoveryReloadOutcome =
  /** Hot-exit backup or the session checkpoint refused; unsaved work stays put. */
  | 'checkpoint-refused'
  /** Something still vetoed beforeunload after the restart latch was armed. */
  | 'unload-vetoed'
  /** No veto signal, but the document outlived the grace window. */
  | 'never-landed'
  /** The host rejected the reload request before navigation could begin. */
  | 'request-failed'

/** Only an ownership-aware request can be withdrawn: its last requester left during preparation. */
export type LazyChunkRecoveryAttemptOutcome = LazyChunkRecoveryReloadOutcome | 'recovery-withdrawn'

export type LazyChunkRecoveryHooks = {
  onBundleReplaced?: () => void
  /** Called right before invoking restart() once replacement and ownership are confirmed; return false to suppress. */
  beforeRestart?: () => boolean
}

// Paired-web hosts may veto navigation without emitting the Electron signal.
export const RELOAD_SETTLE_GRACE_MS = 10_000

type RefusedNavigationWait = {
  outcome: Promise<'unload-vetoed' | 'never-landed'>
  cancel: () => void
}

function waitForRefusedNavigation(win: Window): RefusedNavigationWait {
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  let onUnloadPrevented: () => void = () => undefined
  const cancel = (): void => {
    if (graceTimer !== undefined) {
      clearTimeout(graceTimer)
      graceTimer = undefined
    }
    win.removeEventListener(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT, onUnloadPrevented)
  }
  const outcome = new Promise<'unload-vetoed' | 'never-landed'>((resolve) => {
    const settle = (result: 'unload-vetoed' | 'never-landed'): void => {
      cancel()
      resolve(result)
    }
    onUnloadPrevented = () => settle('unload-vetoed')
    win.addEventListener(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT, onUnloadPrevented)
    graceTimer = setTimeout(() => settle('never-landed'), RELOAD_SETTLE_GRACE_MS)
  })
  return { outcome, cancel }
}

// Paired web answers false and a main without the handler rejects; both keep the reload path.
export async function isInstalledBundleReplaced(win: Window = window): Promise<boolean> {
  try {
    return (await win.api?.app?.isInstalledBundleReplaced?.()) === true
  } catch {
    return false
  }
}

// A reload would boot the newly installed renderer against this old main process and never mount.
export async function requestInstalledBundleRestart(
  win: Window,
  canRecover?: () => boolean,
  hooks?: Pick<LazyChunkRecoveryHooks, 'beforeRestart'>
): Promise<LazyChunkRecoveryAttemptOutcome> {
  if (canRecover?.() === false) {
    return 'recovery-withdrawn'
  }
  const restart = win.api?.app?.restart
  if (typeof restart !== 'function' || hooks?.beforeRestart?.() === false) {
    return 'request-failed'
  }
  try {
    // restart() runs the same backup and checkpoint, and unwinds the restart latch if they fail.
    await restart()
  } catch {
    return 'checkpoint-refused'
  }
  // In the main window restart() resolves after preparation, so the grace window covers only the quit.
  // A space or pop-out window's restart() resolves at the hand-off: the grace window also covers the
  // main window's preparation, and a veto there, which only the main window hears, settles 'never-landed'.
  try {
    return await waitForRefusedNavigation(win).outcome
  } catch {
    return 'request-failed'
  }
}

/**
 * Resolves only if the navigation is refused; a landed reload destroys this document. Once the
 * installed bundle was replaced, recovers through an app restart instead of a reload.
 */
export function requestLazyChunkRecoveryReload(
  win: Window,
  awaitCheckpoint?: () => Promise<void>
): Promise<LazyChunkRecoveryReloadOutcome>
/**
 * Re-checks canRecover and bundle replacement after reload preparation, which can outlast every
 * requester of the chunk and span an update landing on disk.
 */
export function requestLazyChunkRecoveryReload(
  win: Window,
  awaitCheckpoint: (() => Promise<void>) | undefined,
  canRecover: (() => boolean) | undefined,
  hooks?: LazyChunkRecoveryHooks
): Promise<LazyChunkRecoveryAttemptOutcome>
export async function requestLazyChunkRecoveryReload(
  win: Window,
  awaitCheckpoint: () => Promise<void> = () =>
    win.api?.app?.awaitBeforeUnloadCheckpoint?.() ?? Promise.resolve(),
  canRecover?: () => boolean,
  hooks?: LazyChunkRecoveryHooks
): Promise<LazyChunkRecoveryAttemptOutcome> {
  if (await isInstalledBundleReplaced(win)) {
    hooks?.onBundleReplaced?.()
    return requestInstalledBundleRestart(win, canRecover, hooks)
  }
  try {
    await prepareRendererForAppRestart(win, {
      startedEventName: ORCA_APP_RESTART_STARTED_EVENT,
      abortedEventName: ORCA_APP_RESTART_ABORTED_EVENT,
      awaitCheckpoint
    })
  } catch {
    // Never reload over editor buffers that could not be backed up.
    return 'checkpoint-refused'
  }

  let cancelRefusalWait = (): void => undefined
  let shouldUnwindReloadPreparation = true
  try {
    // Re-check before reload() in case an installer swapped app.asar while awaitCheckpoint() waited.
    if (await isInstalledBundleReplaced(win)) {
      shouldUnwindReloadPreparation = false
      win.dispatchEvent(new Event(ORCA_APP_RESTART_ABORTED_EVENT))
      return await requestInstalledBundleRestart(win, canRecover, hooks)
    }
    if (canRecover?.() === false) {
      // Nobody still needs the chunk, so leave the window alone; finally unwinds the restart latch.
      return 'recovery-withdrawn'
    }
    const refused = waitForRefusedNavigation(win)
    cancelRefusalWait = refused.cancel
    win.location.reload()
    return await refused.outcome
  } catch {
    return 'request-failed'
  } finally {
    cancelRefusalWait()
    if (shouldUnwindReloadPreparation) {
      // A surviving document must not retain the restart latch.
      win.dispatchEvent(new Event(ORCA_APP_RESTART_ABORTED_EVENT))
    }
  }
}

type InFlightRestartResult = {
  outcome: LazyChunkRecoveryAttemptOutcome | 'not-replaced'
  bundleReplaced: boolean
}

let inFlightRestart: Promise<InFlightRestartResult> | null = null

export function waitForInFlightRecovery<T>(pending: Promise<T>): Promise<T | 'wait-expired'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'wait-expired'>((resolve) => {
    timer = setTimeout(() => resolve('wait-expired'), RELOAD_SETTLE_GRACE_MS)
  })
  return Promise.race([pending, expired]).finally(() => clearTimeout(timer))
}

export async function isBundleReplacedForFailureContainment(lastError: unknown): Promise<boolean> {
  return (
    typeof window !== 'undefined' &&
    !isKnownDynamicImportFailure(lastError) &&
    (await isInstalledBundleReplaced(window))
  )
}

export function claimRestartAttempt(onClaimed?: () => void): boolean {
  if (readChunkRestartGuardState() !== 'available' || !markChunkRestartAttempted()) {
    return false
  }
  onClaimed?.()
  return true
}

export async function recoverWithRestartWhenReloadExhausted(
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
