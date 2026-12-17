import type { KeybindingOverrides } from '../../../shared/keybindings/types'
import type { BrowserSplitFocusEligibility } from '../../../shared/browser/guest-lifecycle/browser-page-command-target'
import { setupGuestEscapeForwarding } from '../guest-lifecycle/input/shortcuts/browser-guest-escape-forwarding'
import { setupGrabShortcutForwarding } from '../guest-lifecycle/input/shortcuts/browser-guest-grab-shortcuts'
import { setupGuestShortcutForwarding } from '../guest-lifecycle/input/shortcuts/browser-guest-shortcut-forwarding'
import { forwardGuestMousePress } from '../guest-lifecycle/input/browser-guest-mouse-press'
import { forwardGuestWheelZoom } from '../guest-lifecycle/input/browser-guest-wheel-zoom'
import {
  getWorkspaceDocPageGuest,
  readDocPreviewGuestBoundPageId
} from './doc-preview-guest-policy'

/** Forwards Escape, grab/window shortcuts, wheel zoom and split-focus clicks for a workspace-doc guest. */
export function attachWorkspaceDocGuestInput({
  guest,
  host,
  hasActiveGrabOp,
  getKeybindings,
  getFloatingWorkspaceShortcutsActive,
  getSplitFocusEligibility
}: {
  guest: Electron.WebContents
  host: Electron.WebContents
  hasActiveGrabOp: (browserPageId: string) => boolean
  getKeybindings: () => KeybindingOverrides | undefined
  getFloatingWorkspaceShortcutsActive: () => boolean
  getSplitFocusEligibility: (browserPageId: string) => BrowserSplitFocusEligibility | null
}): () => void {
  const resolveHost = (): Electron.WebContents | null => (host.isDestroyed() ? null : host)
  const disposeEscapeForwarding = setupGuestEscapeForwarding({
    guest,
    resolveTarget: () => {
      const browserPageId = readDocPreviewGuestBoundPageId(guest)
      return browserPageId ? { browserPageId, renderer: host } : null
    },
    hasActiveGrabOp
  })
  const disposeGrabShortcutForwarding = setupGrabShortcutForwarding({
    browserTabId: () => readDocPreviewGuestBoundPageId(guest),
    guest,
    resolveRenderer: resolveHost,
    hasActiveGrabOp,
    getKeybindings,
    isCurrentGuest: () => {
      const browserPageId = readDocPreviewGuestBoundPageId(guest)
      return browserPageId !== null && getWorkspaceDocPageGuest(browserPageId, host.id) === guest
    }
  })
  // Why: a focused preview swallows keys, so Orca's window shortcuts (Ctrl+Tab, close tab) are
  // forwarded to its own host as for plugin frames; browser-page chords except zoom stay with the document.
  // Split focus moves from the bound page, which is unknown before the grant binds.
  const disposeShortcutForwarding = setupGuestShortcutForwarding({
    browserTabId: `workspace-doc:${guest.id}`,
    guest,
    resolveRenderer: resolveHost,
    getKeybindings,
    getFloatingWorkspaceShortcutsActive,
    getSplitFocusEligibility: () => {
      const browserPageId = readDocPreviewGuestBoundPageId(guest)
      return browserPageId ? getSplitFocusEligibility(browserPageId) : null
    },
    splitFocusSourcePageId: () => readDocPreviewGuestBoundPageId(guest),
    browserPage: false,
    pageZoomId: () => readDocPreviewGuestBoundPageId(guest)
  })
  // Why: a press in the preview never reaches the host DOM, so its split stays inactive and
  // forwarded shortcuts like Close would act on another split (#22144). Presses only: previews
  // have no history listener for the side buttons a release would send.
  const reportPress = (event: Electron.Event, mouse: Electron.MouseInputEvent): void => {
    if (mouse.type !== 'mouseWheel' && mouse.type !== 'mouseDown') {
      return
    }
    const browserPageId = readDocPreviewGuestBoundPageId(guest)
    if (!browserPageId) {
      return
    }
    if (forwardGuestWheelZoom(event, guest, mouse, browserPageId, resolveHost)) {
      return
    }
    if (mouse.type === 'mouseDown') {
      forwardGuestMousePress(guest, browserPageId, resolveHost, mouse)
    }
  }
  guest.on('before-mouse-event', reportPress)
  return () => {
    disposeEscapeForwarding()
    disposeGrabShortcutForwarding()
    disposeShortcutForwarding()
    try {
      guest.off('before-mouse-event', reportPress)
    } catch {
      // guest may already be destroyed
    }
  }
}
