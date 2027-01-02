import type { BrowserWindow, Event as ElectronEvent, Input, WebContents } from 'electron'
import { textInputOwnsComposition } from '#shared/keybindings/text-input-shortcut-policy'
import { isAgentInjectingInput } from '../../browser/cdp/input/agent-input-injection'
import { isRendererShortcutRecorderFocused } from '../renderer-focus-mirror'
import { onWindowSimpleFullScreenChanged } from './mac-notch-fullscreen'

const WEBVIEW_FULLSCREEN_EXIT_WORLD_ID = 1_212
const GUEST_FULLSCREEN_EXIT_FALLBACK_MS = 250
const EXIT_GUEST_FULLSCREEN_SCRIPT =
  'document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : undefined'
const EXIT_HOST_WEBVIEW_FULLSCREEN_SCRIPT =
  "document.fullscreenElement?.tagName === 'WEBVIEW' ? document.exitFullscreen().catch(() => {}) : undefined"

type BeforeInputListener = (event: ElectronEvent, input: Input) => void

const fullscreenGuestExits = new WeakMap<WebContents, () => void>()
const hiddenGuests = new WeakSet<WebContents>()

export function setGuestHtmlFullscreenVisibility(
  guest: WebContents,
  visible: boolean | null
): void {
  if (visible === false) {
    hiddenGuests.add(guest)
    fullscreenGuestExits.get(guest)?.()
  } else {
    hiddenGuests.delete(guest)
  }
}

/** Undefined unless the guest is in HTML fullscreen. */
export function guestHtmlFullscreenExit(guest: WebContents): (() => void) | undefined {
  return fullscreenGuestExits.get(guest)
}

function isPlainEscapeKeyDown(input: Input): boolean {
  return (
    input.type === 'keyDown' &&
    input.key === 'Escape' &&
    !textInputOwnsComposition(input) &&
    !input.alt &&
    !input.control &&
    !input.meta &&
    !input.shift
  )
}

/**
 * Chromium only exits a <webview>'s HTML fullscreen on Escape while that guest has focus, and
 * leaving window fullscreen (F11 / Toggle Full Screen) leaves HTML fullscreen stuck on the page.
 * Attach Escape and leave-full-screen hooks only while a guest in this window is in HTML fullscreen.
 */
export function installWebviewHtmlFullscreenEscape(window: BrowserWindow): void {
  const host = window.webContents
  const attachedGuests = new Set<WebContents>()
  const fullscreenGuests = new Set<WebContents>()
  const pendingExitGuests = new Set<WebContents>()
  const escapeListeners = new Map<WebContents, BeforeInputListener>()
  let leaveFullScreenAttached = false
  let disposeSimpleFullScreenListener: (() => void) | null = null
  let guestExitFallbackTimer: ReturnType<typeof setTimeout> | null = null
  let leaveFullScreenCheck: ReturnType<typeof setImmediate> | null = null

  const clearGuestExitFallback = (): void => {
    if (guestExitFallbackTimer === null) {
      return
    }
    clearTimeout(guestExitFallbackTimer)
    guestExitFallbackTimer = null
  }

  const clearLeaveFullScreenCheck = (): void => {
    if (leaveFullScreenCheck === null) {
      return
    }
    clearImmediate(leaveFullScreenCheck)
    leaveFullScreenCheck = null
  }

  // Only used when a fullscreen guest has crashed or been destroyed; exiting the host <webview>
  // while the guest is alive leaves Chromium swallowing subsequent guest Escape keys.
  const exitHostWebviewFullscreen = (): void => {
    if (window.isDestroyed() || host.isDestroyed()) {
      return
    }
    void host.executeJavaScript(EXIT_HOST_WEBVIEW_FULLSCREEN_SCRIPT).catch(() => {})
  }

  const sendGuestFullscreenEscape = (guest: WebContents): void => {
    if (guest.isDestroyed() || !fullscreenGuests.has(guest)) {
      return
    }
    guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  }

  // Browser-side Escape exits hung or still-loading guests (including nested iframes) without
  // breaking subsequent guest Escape delivery.
  const scheduleGuestExitFallback = (): void => {
    if (
      guestExitFallbackTimer !== null ||
      pendingExitGuests.size === 0 ||
      window.isDestroyed() ||
      host.isDestroyed()
    ) {
      return
    }
    guestExitFallbackTimer = setTimeout(() => {
      guestExitFallbackTimer = null
      const pending = [...pendingExitGuests]
      pendingExitGuests.clear()
      let sawDestroyedFullscreenGuest = false
      for (const guest of pending) {
        if (!fullscreenGuests.has(guest)) {
          continue
        }
        if (guest.isDestroyed()) {
          sawDestroyedFullscreenGuest = true
        } else {
          sendGuestFullscreenEscape(guest)
        }
      }
      if (sawDestroyedFullscreenGuest) {
        const hasLiveFullscreenGuest = [...fullscreenGuests].some((guest) => !guest.isDestroyed())
        if (!hasLiveFullscreenGuest) {
          exitHostWebviewFullscreen()
        }
      }
    }, GUEST_FULLSCREEN_EXIT_FALLBACK_MS)
    guestExitFallbackTimer.unref?.()
  }

  const exitGuestsHtmlFullscreen = (guests: Iterable<WebContents>): void => {
    let hasLiveGuest = false
    let needsFallback = false
    for (const guest of Array.from(guests)) {
      if (guest.isDestroyed()) {
        continue
      }
      hasLiveGuest = true
      if (guest.isLoadingMainFrame()) {
        // Electron defers executeJavaScriptInIsolatedWorld until did-stop-loading; exit via
        // browser-side Escape immediately so a queued script cannot kill a later fullscreen session.
        sendGuestFullscreenEscape(guest)
      } else {
        pendingExitGuests.add(guest)
        needsFallback = true
        // Isolated world bypasses page overrides and exits nested iframe fullscreen where host fullscreenElement is null.
        void guest
          .executeJavaScriptInIsolatedWorld(WEBVIEW_FULLSCREEN_EXIT_WORLD_ID, [
            { code: EXIT_GUEST_FULLSCREEN_SCRIPT }
          ])
          .catch(() => {})
      }
    }
    if (needsFallback) {
      scheduleGuestExitFallback()
    } else if (!hasLiveGuest) {
      const hasOtherLiveFullscreenGuest = [...fullscreenGuests].some(
        (guest) => !guest.isDestroyed()
      )
      if (!hasOtherLiveFullscreenGuest) {
        clearGuestExitFallback()
        exitHostWebviewFullscreen()
      }
    }
  }

  const attachEscapeListener = (target: WebContents, guardAgentInput: boolean): void => {
    if (escapeListeners.has(target) || target.isDestroyed()) {
      return
    }
    const listener: BeforeInputListener = (event, input) => {
      if (!isPlainEscapeKeyDown(input) || isRendererShortcutRecorderFocused(host)) {
        return
      }
      if (guardAgentInput && isAgentInjectingInput(target)) {
        return
      }
      event.preventDefault()
      if (!input.isAutoRepeat) {
        exitGuestsHtmlFullscreen(fullscreenGuests)
      }
    }
    target.prependListener('before-input-event', listener)
    escapeListeners.set(target, listener)
  }

  const detachEscapeListener = (target: WebContents): void => {
    const listener = escapeListeners.get(target)
    if (!listener) {
      return
    }
    escapeListeners.delete(target)
    if (!target.isDestroyed()) {
      target.removeListener('before-input-event', listener)
    }
  }

  const detachAllEscapeListeners = (): void => {
    for (const [target, listener] of escapeListeners) {
      if (!target.isDestroyed()) {
        target.removeListener('before-input-event', listener)
      }
    }
    escapeListeners.clear()
  }

  const onLeaveFullScreen = (): void => {
    if (leaveFullScreenCheck !== null || fullscreenGuests.size === 0) {
      return
    }
    // leave-full-screen can arrive before leave-html-full-screen during a normal guest exit.
    leaveFullScreenCheck = setImmediate(() => {
      leaveFullScreenCheck = null
      if (window.isDestroyed() || host.isDestroyed() || fullscreenGuests.size === 0) {
        return
      }
      const remaining = [...fullscreenGuests].filter((guest) => !pendingExitGuests.has(guest))
      if (remaining.length > 0) {
        exitGuestsHtmlFullscreen(remaining)
      }
    })
    leaveFullScreenCheck.unref?.()
  }

  const syncEscapeHooks = (): void => {
    if (fullscreenGuests.size === 0 || window.isDestroyed() || host.isDestroyed()) {
      clearLeaveFullScreenCheck()
      detachAllEscapeListeners()
      if (leaveFullScreenAttached) {
        leaveFullScreenAttached = false
        disposeSimpleFullScreenListener?.()
        disposeSimpleFullScreenListener = null
        if (!window.isDestroyed()) {
          window.removeListener('leave-full-screen', onLeaveFullScreen)
        }
      }
      return
    }

    attachEscapeListener(host, false)
    if (!leaveFullScreenAttached) {
      leaveFullScreenAttached = true
      window.on('leave-full-screen', onLeaveFullScreen)
      disposeSimpleFullScreenListener = onWindowSimpleFullScreenChanged(window, (active) => {
        if (!active) {
          onLeaveFullScreen()
        }
      })
    }
    for (const guest of attachedGuests) {
      if (fullscreenGuests.has(guest)) {
        detachEscapeListener(guest)
      } else {
        attachEscapeListener(guest, true)
      }
    }
  }

  const clearPendingExit = (guest: WebContents): void => {
    pendingExitGuests.delete(guest)
    if (pendingExitGuests.size === 0) {
      clearGuestExitFallback()
    }
  }

  const removeFullscreenGuest = (guest: WebContents, exitHostIfEmpty: boolean): void => {
    fullscreenGuestExits.delete(guest)
    clearPendingExit(guest)
    if (!fullscreenGuests.delete(guest)) {
      return
    }
    if (exitHostIfEmpty && fullscreenGuests.size === 0) {
      exitHostWebviewFullscreen()
    }
    syncEscapeHooks()
  }

  const onDidAttachWebview = (_event: ElectronEvent, guest: WebContents): void => {
    if (attachedGuests.has(guest) || guest.isDestroyed()) {
      return
    }
    attachedGuests.add(guest)
    if (fullscreenGuests.size > 0) {
      attachEscapeListener(guest, true)
    }

    const onEnterHtmlFullScreen = (): void => {
      if (guest.isDestroyed()) {
        return
      }
      clearLeaveFullScreenCheck()
      clearPendingExit(guest)
      fullscreenGuests.add(guest)
      fullscreenGuestExits.set(guest, () => {
        exitGuestsHtmlFullscreen([guest])
      })
      syncEscapeHooks()
      if (hiddenGuests.has(guest)) {
        exitGuestsHtmlFullscreen([guest])
      }
    }

    const onLeaveHtmlFullScreen = (): void => removeFullscreenGuest(guest, false)
    const onGuestRenderProcessGone = (): void => removeFullscreenGuest(guest, true)

    guest.on('enter-html-full-screen', onEnterHtmlFullScreen)
    guest.on('leave-html-full-screen', onLeaveHtmlFullScreen)
    guest.on('render-process-gone', onGuestRenderProcessGone)
    guest.once('destroyed', () => {
      attachedGuests.delete(guest)
      detachEscapeListener(guest)
      hiddenGuests.delete(guest)
      removeFullscreenGuest(guest, true)
    })
  }

  const clearFullscreenGuests = (): void => {
    clearGuestExitFallback()
    clearLeaveFullScreenCheck()
    pendingExitGuests.clear()
    for (const guest of fullscreenGuests) {
      fullscreenGuestExits.delete(guest)
    }
    fullscreenGuests.clear()
  }

  const onHostRenderProcessGone = (): void => {
    clearFullscreenGuests()
    syncEscapeHooks()
  }

  host.on('did-attach-webview', onDidAttachWebview)
  host.on('render-process-gone', onHostRenderProcessGone)
  window.once('closed', () => {
    clearFullscreenGuests()
    attachedGuests.clear()
    syncEscapeHooks()
    if (!host.isDestroyed()) {
      host.removeListener('did-attach-webview', onDidAttachWebview)
      host.removeListener('render-process-gone', onHostRenderProcessGone)
    }
  })
}
