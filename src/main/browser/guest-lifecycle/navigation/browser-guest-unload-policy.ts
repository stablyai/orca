import { BROWSER_GUEST_UNLOAD_TIMEOUT_MS } from '../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'

// Chromium can report proceed=true after its 500 ms beforeunload timeout.
const NATIVE_UNLOAD_REPLY_DEADLINE_MS = 450

type BrowserGuestUnloadOutcome = 'destroyed' | 'prevented' | 'timed-out' | 'aborted' | 'failed'

type UnloadAttempt = {
  prevented: boolean
  completeCheck: (proceed: boolean) => void
}

// A timed-out check leaves a weak marker to veto a late native reply.
const attempts = new WeakMap<Electron.WebContents, UnloadAttempt | null>()

// Electron uses preventDefault() on will-prevent-unload to allow leaving the page.
export function allowPageUnload(event: Electron.Event): void {
  event.preventDefault()
}

export function installBrowserGuestUnloadPolicy(guest: Electron.WebContents): () => void {
  const willPreventUnload = (event: Electron.Event): void => {
    const attempt = attempts.get(guest)
    if (attempt) {
      attempt.prevented = true
    } else {
      allowPageUnload(event)
    }
  }
  const beforeUnloadFired = (event: Electron.Event, proceed: boolean): void => {
    if (!attempts.has(guest)) {
      return
    }
    // Electron's native close ignores a negative beforeunload reply for webviews unless this event is vetoed.
    event.preventDefault()
    const attempt = attempts.get(guest)
    if (attempt) {
      attempt.completeCheck(proceed)
    } else {
      attempts.delete(guest)
    }
  }
  const forgetStaleAttempt = (): void => {
    if (attempts.get(guest) === null) {
      attempts.delete(guest)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron emits private events on its EventEmitter.
  const events = guest as unknown as NodeJS.EventEmitter
  guest.on('will-prevent-unload', willPreventUnload)
  guest.on('did-navigate', forgetStaleAttempt)
  guest.on('render-process-gone', forgetStaleAttempt)
  events.on('-before-unload-fired', beforeUnloadFired)
  return () => {
    guest.off('will-prevent-unload', willPreventUnload)
    guest.off('did-navigate', forgetStaleAttempt)
    guest.off('render-process-gone', forgetStaleAttempt)
    events.off('-before-unload-fired', beforeUnloadFired)
  }
}

export function canAttemptBrowserGuestUnload(guest: Electron.WebContents): boolean {
  return !guest.isDestroyed() && !attempts.has(guest)
}

type UnloadOptions = {
  prepare?: (signal: AbortSignal) => Promise<boolean>
  canClose?: () => boolean
  onDestroyed?: () => void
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
  guest.on('did-start-navigation', abort)
  guest.on('did-navigate', abort)
  guest.on('did-frame-navigate', abort)
  guest.on('did-navigate-in-page', abort)
  try {
    if (options.prepare && !(await options.prepare(signal))) {
      return 'aborted'
    }
    if (signal.aborted || !canAttemptBrowserGuestUnload(guest)) {
      return 'aborted'
    }
    return await closeBrowserGuest(guest, { ...options, signal })
  } catch {
    return 'failed'
  } finally {
    guest.off('did-start-navigation', abort)
    guest.off('did-navigate', abort)
    guest.off('did-frame-navigate', abort)
    guest.off('did-navigate-in-page', abort)
  }
}

function closeBrowserGuest(
  guest: Electron.WebContents,
  options: UnloadOptions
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
      if (awaitingNativeReply && !checked) {
        attempts.set(guest, null)
      } else {
        attempts.delete(guest)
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
    attempts.set(guest, attempt)
    close(true)
  })
}
