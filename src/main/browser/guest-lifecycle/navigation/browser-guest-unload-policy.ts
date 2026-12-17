import { BROWSER_GUEST_UNLOAD_TIMEOUT_MS } from '../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'

// Chromium can report proceed=true after its 500 ms beforeunload timeout.
export const NATIVE_UNLOAD_REPLY_DEADLINE_MS = 450

type BrowserGuestUnloadOutcome = 'destroyed' | 'prevented' | 'timed-out' | 'aborted' | 'failed'

export type UnloadAttempt = {
  prevented: boolean
  completeCheck: (proceed: boolean) => void
}

type UnloadCheck = { onInterrupted?: () => void }
const checks = new WeakMap<AbortSignal, UnloadCheck>()
// An interrupted check still owns its native reply until Electron acknowledges the veto.
export const unloadAttempts = new WeakMap<Electron.WebContents, UnloadAttempt | UnloadCheck>()
export const unloadPolicyInstalled = new WeakSet<Electron.WebContents>()
export const unloadIdleWaiters = new WeakMap<
  Electron.WebContents,
  Set<(proceed: boolean | null) => void>
>()

export function clearUnloadAttempt(
  guest: Electron.WebContents,
  proceed: boolean | null = null
): void {
  unloadAttempts.delete(guest)
  const waiters = unloadIdleWaiters.get(guest)
  if (waiters) {
    unloadIdleWaiters.delete(guest)
    for (const notify of waiters) {
      notify(proceed)
    }
  }
}

/** Only the refresh admitted by this unload can retry while the main document survives. */
export function onBrowserGuestUnloadInterrupted(
  signal: AbortSignal,
  retry: () => void
): (() => void) | undefined {
  const check = checks.get(signal)
  if (!check) {
    return undefined
  }
  check.onInterrupted = retry
  return () => {
    delete check.onInterrupted
  }
}

// Electron uses preventDefault() on will-prevent-unload to allow leaving the page.
export function allowPageUnload(event: Electron.Event): void {
  event.preventDefault()
}

export function installBrowserGuestUnloadPolicy(guest: Electron.WebContents): () => void {
  unloadPolicyInstalled.add(guest)
  const willPreventUnload = (event: Electron.Event): void => {
    const attempt = unloadAttempts.get(guest)
    if (attempt && 'completeCheck' in attempt) {
      attempt.prevented = true
    } else if (attempt?.onInterrupted) {
      delete attempt.onInterrupted
    } else {
      allowPageUnload(event)
    }
  }
  const beforeUnloadFired = (event: Electron.Event, proceed: boolean): void => {
    const attempt = unloadAttempts.get(guest)
    if (!attempt) {
      return
    }
    // Electron's native close ignores a negative beforeunload reply for webviews unless this event is vetoed.
    event.preventDefault()
    if ('completeCheck' in attempt) {
      attempt.completeCheck(proceed)
    } else {
      clearUnloadAttempt(guest, proceed)
      if (proceed) {
        attempt.onInterrupted?.()
      }
    }
  }
  const forgetStaleAttempt = (): void => {
    const attempt = unloadAttempts.get(guest)
    if (attempt && !('completeCheck' in attempt)) {
      clearUnloadAttempt(guest, null)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron emits private events on its EventEmitter.
  const events = guest as unknown as NodeJS.EventEmitter
  guest.on('will-prevent-unload', willPreventUnload)
  guest.on('did-navigate', forgetStaleAttempt)
  guest.on('render-process-gone', forgetStaleAttempt)
  events.on('-before-unload-fired', beforeUnloadFired)
  return () => {
    unloadPolicyInstalled.delete(guest)
    guest.off('will-prevent-unload', willPreventUnload)
    guest.off('did-navigate', forgetStaleAttempt)
    guest.off('render-process-gone', forgetStaleAttempt)
    events.off('-before-unload-fired', beforeUnloadFired)
  }
}

export function canAttemptBrowserGuestUnload(guest: Electron.WebContents): boolean {
  return !guest.isDestroyed() && !unloadAttempts.has(guest)
}

type UnloadOptions = {
  prepare?: (signal: AbortSignal) => Promise<boolean>
  canClose?: () => boolean
  onDestroyed?: () => void
  onRetryableAbort?: () => void
  signal?: AbortSignal
  timeoutMs?: number
}

export async function attemptBrowserGuestUnload(
  guest: Electron.WebContents,
  options: UnloadOptions = {}
): Promise<BrowserGuestUnloadOutcome> {
  if (!canAttemptBrowserGuestUnload(guest) || options.signal?.aborted) {
    return 'failed'
  }
  // A history change invalidates the snapshot even if it returns to the same URL before refresh ends.
  const navigation = new AbortController()
  const abort = (): void => navigation.abort()
  const signal = options.signal
    ? AbortSignal.any([navigation.signal, options.signal])
    : navigation.signal
  const check: UnloadCheck = { onInterrupted: options.onRetryableAbort }
  let interrupted = false
  checks.set(signal, check)
  const interrupt = (): void => {
    if (signal.aborted) {
      return
    }
    interrupted = true
    abort()
    const attempt = unloadAttempts.get(guest)
    if (!attempt) {
      check.onInterrupted?.()
    } else if (!('completeCheck' in attempt)) {
      unloadAttempts.set(guest, check)
    }
  }
  guest.on('did-start-navigation', interrupt)
  guest.on('did-navigate', abort)
  guest.on('did-frame-navigate', abort)
  guest.on('did-navigate-in-page', interrupt)
  guest.on('unresponsive', interrupt)
  try {
    const prepared = !options.prepare || (await options.prepare(signal))
    const outcome =
      prepared && !signal.aborted && canAttemptBrowserGuestUnload(guest)
        ? await closeBrowserGuest(guest, { ...options, signal }, check)
        : 'aborted'
    // An interruption owns the retry until the native reply rules out a refusal.
    if (outcome === 'aborted' && !interrupted) {
      options.onRetryableAbort?.()
    }
    return outcome
  } catch {
    return 'failed'
  } finally {
    checks.delete(signal)
    guest.off('did-start-navigation', interrupt)
    guest.off('did-navigate', abort)
    guest.off('did-frame-navigate', abort)
    guest.off('did-navigate-in-page', interrupt)
    guest.off('unresponsive', interrupt)
  }
}

function closeBrowserGuest(
  guest: Electron.WebContents,
  options: UnloadOptions,
  check: UnloadCheck
): Promise<BrowserGuestUnloadOutcome> {
  return new Promise((resolve) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron emits close on its EventEmitter before destroying the guest.
    const events = guest as unknown as NodeJS.EventEmitter
    let checked = false
    let closing = false
    let settled = false
    const started = performance.now()
    const finish = (outcome: BrowserGuestUnloadOutcome, awaitingNativeReply = false): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', abort)
      if (outcome === 'prevented' || attempt.prevented) {
        delete check.onInterrupted
      }
      if (awaitingNativeReply && !checked) {
        unloadAttempts.set(guest, {})
      } else {
        clearUnloadAttempt(guest, outcome === 'prevented' ? false : null)
      }
      try {
        events.off('close', closeStarted)
        guest.off('destroyed', destroyed)
        guest.off('render-process-gone', rendererGone)
      } catch {
        // Electron may have disposed the guest while emitting destroyed.
      }
      resolve(outcome)
    }
    const abort = (): void => {
      if (!closing) {
        finish('aborted', true)
      }
    }
    const rendererGone = (): void => {
      if (!closing) {
        finish('aborted')
      }
    }
    const closeStarted = (): void => {
      closing = true
    }
    const destroyed = (): void => {
      if (!closing) {
        finish('aborted')
        return
      }
      options.signal?.removeEventListener('abort', abort)
      try {
        options.onDestroyed?.()
        finish('destroyed')
      } catch {
        finish('failed')
      }
    }
    const close = (waitForBeforeUnload: boolean): void => {
      try {
        if (options.canClose?.() === false || settled) {
          finish('aborted')
        } else {
          guest.close({ waitForBeforeUnload })
        }
      } catch {
        finish('failed')
      }
    }
    const attempt: UnloadAttempt = {
      prevented: false,
      completeCheck: (proceed) => {
        checked = true
        if (!proceed || attempt.prevented) {
          finish('prevented')
          return
        }
        if (performance.now() - started >= NATIVE_UNLOAD_REPLY_DEADLINE_MS) {
          finish('timed-out')
          return
        }
        // Let Electron finish cancelling the first close before rechecking and closing a clean page.
        queueMicrotask(() => {
          if (!settled) {
            close(false)
          }
        })
      }
    }
    const timer = setTimeout(
      () => finish('timed-out', true),
      options.timeoutMs ?? BROWSER_GUEST_UNLOAD_TIMEOUT_MS
    )
    timer.unref()

    events.on('close', closeStarted)
    guest.prependOnceListener('destroyed', destroyed)
    guest.once('render-process-gone', rendererGone)
    options.signal?.addEventListener('abort', abort, { once: true })
    unloadAttempts.set(guest, attempt)
    close(true)
  })
}
