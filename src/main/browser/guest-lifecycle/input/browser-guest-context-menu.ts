import { screen } from 'electron'
import type {
  BrowserContextMenuRequestedEvent,
  BrowserFrameSpellingSelection
} from '#shared/browser/guest-lifecycle/browser-guest-events'
import {
  isContextMenuFromInjectedPress,
  readGuestContextMenuTarget
} from './browser-guest-context-menu-target'
import type { BrowserExtensionContextMenuPayload } from '#shared/browser/extensions/browser-extension-context-menu-types'
import type { ResolveRenderer } from '../browser-guest-renderer-target'
import { isCurrentLinuxWaylandSession } from '../../../startup/linux-display/current-linux-wayland-session'

export type BuildExtensionPageContextMenu = (
  guest: Electron.WebContents,
  params: Electron.ContextMenuParams
) => BrowserExtensionContextMenuPayload | null

type FrameSpellingMenu = {
  id: number
  rendererId: number
  frame: Electron.WebFrameMain
  frameToken: string
  suggestions: string[]
}
const frameMenus = new WeakMap<Electron.WebContents, FrameSpellingMenu>()
let nextMenuId = 1

export async function replaceFrameMisspelling(
  guest: Electron.WebContents,
  rendererId: number,
  { menuId, word }: BrowserFrameSpellingSelection
): Promise<void> {
  const menu = frameMenus.get(guest)
  if (
    !menu ||
    menu.rendererId !== rendererId ||
    menu.id !== menuId ||
    !menu.suggestions.includes(word)
  ) {
    return
  }
  // Consume the selection before waiting for the frame to prevent a double edit.
  menu.suggestions = []
  const { frame } = menu
  // Electron can reuse the same WebFrameMain for a new document while the menu or focus is pending.
  const isCurrent = (): boolean =>
    frameMenus.get(guest) === menu &&
    !guest.isDestroyed() &&
    !frame.isDestroyed() &&
    !frame.detached &&
    frame.frameToken === menu.frameToken
  try {
    if (!isCurrent() || !guest.focusedFrame) {
      return
    }
    // The webview regained focus on its main frame, even when the editor is in a child.
    await frame.executeJavaScript('void window.focus()')
    if (isCurrent() && guest.focusedFrame === frame) {
      guest.replaceMisspelling(word)
    }
  } catch {
    // The frame may navigate or disappear while returning focus.
  } finally {
    if (frameMenus.get(guest) === menu) {
      frameMenus.delete(guest)
    }
  }
}

export function setupGuestContextMenu(args: {
  browserTabId: string
  guest: Electron.WebContents
  resolveRenderer: ResolveRenderer
  /** The items extensions add to the page's menu, or null for none. */
  buildExtensionMenu: BuildExtensionPageContextMenu
}): () => void {
  const { browserTabId, guest, resolveRenderer, buildExtensionMenu } = args
  const handler = (_event: Electron.Event, params: Electron.ContextMenuParams): void => {
    const renderer = resolveRenderer(browserTabId)
    if (!renderer) {
      return
    }
    const cursor = isCurrentLinuxWaylandSession() ? undefined : screen.getCursorScreenPoint()
    const target = readGuestContextMenuTarget(guest, params)
    const spelling = target.editable?.spelling
    if (spelling?.suggestions.length) {
      const frame = params.frame
      if (frame?.parent) {
        const id = nextMenuId++
        frameMenus.set(guest, {
          id,
          rendererId: renderer.id,
          frame,
          frameToken: frame.frameToken,
          suggestions: spelling.suggestions
        })
        spelling.frameMenuId = id
      }
    }
    renderer.send('browser:context-menu-requested', {
      ...target,
      browserPageId: browserTabId,
      screenX: cursor?.x,
      screenY: cursor?.y,
      extensionMenu: buildExtensionMenu(guest, params) ?? undefined
    } satisfies BrowserContextMenuRequestedEvent)
  }

  // Listen only while the menu is open to avoid per-mouse-event IPC.
  let dismissHandler: ((_event: Electron.Event, mouse: Electron.MouseInputEvent) => void) | null =
    null

  const removeDismissListener = (): void => {
    frameMenus.delete(guest)
    if (dismissHandler) {
      try {
        guest.off('before-mouse-event', dismissHandler)
      } catch {
        /* guest may already be destroyed */
      }
      dismissHandler = null
    }
  }

  const contextMenuHandler = (_event: Electron.Event, params: Electron.ContextMenuParams): void => {
    // An agent's or remote viewer's right-click must not open a menu over this desktop's user.
    if (isContextMenuFromInjectedPress(guest)) {
      return
    }
    removeDismissListener()
    handler(_event, params)

    dismissHandler = (_evt: Electron.Event, mouse: Electron.MouseInputEvent): void => {
      if (mouse.type !== 'mouseDown') {
        return
      }
      // Right-click precedes the next context-menu event; dismissal here would flash the menu.
      if (mouse.button === 'right') {
        return
      }
      const renderer = resolveRenderer(browserTabId)
      if (renderer) {
        renderer.send('browser:context-menu-dismissed', { browserPageId: browserTabId })
      }
      removeDismissListener()
    }
    guest.on('before-mouse-event', dismissHandler)
  }

  guest.on('context-menu', contextMenuHandler)

  return () => {
    try {
      guest.off('context-menu', contextMenuHandler)
      removeDismissListener()
    } catch {
      // The guest may already be destroyed.
    }
  }
}
