import type { BrowserWindow, Event as ElectronEvent, Input, WebContents } from 'electron'
import { textInputOwnsComposition } from '../../../shared/keybindings/text-input-shortcut-policy'
import { isAgentInjectingInput } from '../../browser/cdp/input/agent-input-injection'
import { isRendererShortcutRecorderFocused } from '../renderer-focus-mirror'

const WEBVIEW_FULLSCREEN_EXIT_WORLD_ID = 1_212
const HOST_FULLSCREEN_EXIT_FALLBACK_MS = 250
const EXIT_GUEST_FULLSCREEN_SCRIPT =
  'document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : undefined'
const EXIT_HOST_WEBVIEW_FULLSCREEN_SCRIPT =
  "document.fullscreenElement?.tagName === 'WEBVIEW' ? document.exitFullscreen().catch(() => {}) : undefined"

type BeforeInputListener = (event: ElectronEvent, input: Input) => void

const fullscreenGuestExits = new WeakMap<WebContents, () => void>()

export function exitGuestHtmlFullscreenIfActive(guest: WebContents): void {
  fullscreenGuestExits.get(guest)?.()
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
  const escapeListeners = new Map<WebContents, BeforeInputListener>()
  let leaveFullScreenAttached = false
  let hostExitFallbackTimer: ReturnType<typeof setTimeout> | null = null

  const clearHostFullscreenExitFallback = (): void => {
    if (hostExitFallbackTimer === null) {
      return
    }
    clearTimeout(hostExitFallbackTimer)
    hostExitFallbackTimer = null
  }

  const exitHostWebviewFullscreen = (): void => {
    if (window.isDestroyed() || host.isDestroyed()) {
      return
    }
    void host.executeJavaScript(EXIT_HOST_WEBVIEW_FULLSCREEN_SCRIPT).catch(() => {})
  }

  // Exit through the guest first; exiting the host <webview> first leaves Chromium swallowing guest Esc.
  const scheduleHostFullscreenExitFallback = (): void => {
    if (
      hostExitFallbackTimer !== null ||
      fullscreenGuests.size === 0 ||
      window.isDestroyed() ||
      host.isDestroyed()
    ) {
      return
    }
    hostExitFallbackTimer = setTimeout(() => {
      hostExitFallbackTimer = null
      if (fullscreenGuests.size > 0) {
        exitHostWebviewFullscreen()
      }
    }, HOST_FULLSCREEN_EXIT_FALLBACK_MS)
    hostExitFallbackTimer.unref?.()
  }

  const exitSingleGuestHtmlFullscreen = (guest: WebContents): boolean => {
    if (guest.isDestroyed()) {
      return false
    }
    // Isolated world bypasses page overrides and exits nested iframe fullscreen where host fullscreenElement is null.
    void guest
      .executeJavaScriptInIsolatedWorld(WEBVIEW_FULLSCREEN_EXIT_WORLD_ID, [
        { code: EXIT_GUEST_FULLSCREEN_SCRIPT }
      ])
      .catch(() => {})
    return true
  }

  const exitWebviewHtmlFullscreen = (): void => {
    let dispatchedGuestExit = false
    for (const guest of fullscreenGuests) {
      if (exitSingleGuestHtmlFullscreen(guest)) {
        dispatchedGuestExit = true
      }
    }
    if (dispatchedGuestExit) {
      scheduleHostFullscreenExitFallback()
    } else {
      clearHostFullscreenExitFallback()
      exitHostWebviewFullscreen()
    }
  }

  const attachEscapeListener = (target: WebContents, guardAgentInput: boolean): void => {
    if (target.isDestroyed() || escapeListeners.has(target)) {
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
        exitWebviewHtmlFullscreen()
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
    if (fullscreenGuests.size > 0 && hostExitFallbackTimer === null) {
      exitWebviewHtmlFullscreen()
    }
  }

  const syncEscapeHooks = (): void => {
    if (fullscreenGuests.size === 0 || window.isDestroyed() || host.isDestroyed()) {
      detachAllEscapeListeners()
      if (leaveFullScreenAttached) {
        leaveFullScreenAttached = false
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
    }
    for (const guest of attachedGuests) {
      if (fullscreenGuests.has(guest)) {
        detachEscapeListener(guest)
      } else {
        attachEscapeListener(guest, true)
      }
    }
  }

  const onDidAttachWebview = (_event: ElectronEvent, guest: WebContents): void => {
    if (guest.isDestroyed() || attachedGuests.has(guest)) {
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
      clearHostFullscreenExitFallback()
      fullscreenGuests.add(guest)
      fullscreenGuestExits.set(guest, () => {
        const dispatchedGuestExit = exitSingleGuestHtmlFullscreen(guest)
        if (fullscreenGuests.size <= 1) {
          if (dispatchedGuestExit) {
            scheduleHostFullscreenExitFallback()
          } else {
            clearHostFullscreenExitFallback()
            exitHostWebviewFullscreen()
          }
        }
      })
      syncEscapeHooks()
    }

    const onLeaveHtmlFullScreen = (): void => {
      fullscreenGuestExits.delete(guest)
      if (!fullscreenGuests.delete(guest)) {
        return
      }
      if (fullscreenGuests.size === 0) {
        clearHostFullscreenExitFallback()
      }
      syncEscapeHooks()
    }

    const onGuestRenderProcessGone = (): void => {
      fullscreenGuestExits.delete(guest)
      if (!fullscreenGuests.delete(guest)) {
        return
      }
      if (fullscreenGuests.size === 0) {
        clearHostFullscreenExitFallback()
        exitHostWebviewFullscreen()
      }
      syncEscapeHooks()
    }

    guest.on('enter-html-full-screen', onEnterHtmlFullScreen)
    guest.on('leave-html-full-screen', onLeaveHtmlFullScreen)
    guest.on('render-process-gone', onGuestRenderProcessGone)
    guest.once('destroyed', () => {
      attachedGuests.delete(guest)
      detachEscapeListener(guest)
      fullscreenGuestExits.delete(guest)
      const wasFullscreen = fullscreenGuests.delete(guest)
      if (wasFullscreen && fullscreenGuests.size === 0) {
        clearHostFullscreenExitFallback()
        exitHostWebviewFullscreen()
      }
      syncEscapeHooks()
    })
  }

  const clearFullscreenGuests = (): void => {
    clearHostFullscreenExitFallback()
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
