import { protectBrowserGuestUnload } from '../manager/registration/browser-guest-discard-protection'

const UNLOAD_ATTEMPT_TIMEOUT_MS = 5_000
const unloadProbes = new WeakMap<Electron.WebContents, () => void>()

export type BrowserGuestUnloadAttemptResult = 'unloaded' | 'prevented' | 'aborted'

// Electron requires preventDefault() on will-prevent-unload to allow leaving the page.
export function allowPageUnload(event: Electron.Event): void {
  event.preventDefault()
}

// Allow ordinary navigations to leave, but honor beforeunload during a Memory Saver discard check.
export function createBrowserGuestUnloadPolicyHandler(
  guest: Electron.WebContents
): (event: Electron.Event) => void {
  return (event) => {
    const onPrevented = unloadProbes.get(guest)
    if (onPrevented) {
      onPrevented()
      return
    }
    event.preventDefault()
  }
}

/**
 * Lets the page decide whether it can unload before Memory Saver frees it.
 * On `will-prevent-unload`, does not call `preventDefault`, keeps the guest alive, and marks it protected.
 */
export function attemptBrowserGuestUnload(
  guest: Electron.WebContents,
  onWillDestroy?: () => void,
  timeoutMs = UNLOAD_ATTEMPT_TIMEOUT_MS
): Promise<BrowserGuestUnloadAttemptResult> {
  if (guest.isDestroyed() || guest.isCrashed?.() || unloadProbes.has(guest)) {
    return Promise.resolve('aborted')
  }
  return new Promise<BrowserGuestUnloadAttemptResult>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (unloadProbes.get(guest) === handlePrevented) {
        unloadProbes.delete(guest)
      }
      try {
        guest.off('destroyed', handleDestroyed)
        guest.off('will-prevent-unload', handlePrevented)
        guest.off('render-process-gone', handleAborted)
        guest.off('unresponsive', handleAborted)
        guest.off('did-start-navigation', handleNavigation)
      } catch {
        // Guest may already be destroyed.
      }
    }
    const finish = (result: BrowserGuestUnloadAttemptResult): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(result)
    }
    const handleDestroyed = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      try {
        onWillDestroy?.()
      } finally {
        resolve('unloaded')
      }
    }
    const handlePrevented = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      protectBrowserGuestUnload(guest)
      resolve('prevented')
    }
    const handleAborted = (): void => {
      finish('aborted')
    }
    const handleNavigation = (
      details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
    ): void => {
      if (details?.isMainFrame && !details.isSameDocument) {
        finish('aborted')
      }
    }

    unloadProbes.set(guest, handlePrevented)
    // Run before guest teardown listeners so history/freed state commits while the page entry still owns this guest.
    guest.prependOnceListener('destroyed', handleDestroyed)
    guest.on('will-prevent-unload', handlePrevented)
    guest.once('render-process-gone', handleAborted)
    guest.once('unresponsive', handleAborted)
    guest.on('did-start-navigation', handleNavigation)
    timer = setTimeout(handleAborted, timeoutMs)
    timer.unref?.()

    try {
      guest.close({ waitForBeforeUnload: true })
    } catch {
      finish('aborted')
    }
  })
}
