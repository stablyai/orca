import { ipcMain, type BrowserWindow, type IpcMainEvent, type WebContents } from 'electron'
import {
  NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH,
  NATIVE_CHAT_VISUAL_GUEST_THEME_READ,
  NATIVE_CHAT_VISUAL_GUEST_THEME_UPDATE,
  nativeChatVisualGuestTheme,
  type NativeChatVisualTheme,
  type NativeChatVisualGuestTheme
} from '../../shared/native-chat/visuals/native-chat-visual-shell'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { nativeChatScratchRootFor } from '../native-chat/conversation-files/native-chat-scratch-folder'
import { browserSiteDisplayController } from '../browser/site-settings/display/browser-site-display-controller'
import { isNativeChatVisualGuestLocation } from '../native-chat/conversation-files/native-chat-visual-guest-location'
import { localBrowserProfileIdForSession } from '../browser/sessions/profiles/browser-session-local-profile'

type HostVisualGuestThemeState = {
  theme: NativeChatVisualGuestTheme | null
  readonly guests: Map<number, WebContents>
  readonly watched: WeakSet<WebContents>
}

const hosts = new Map<WebContents, HostVisualGuestThemeState>()
let ipcInstalled = false

function handlePublish(event: IpcMainEvent, value: NativeChatVisualTheme): void {
  // Always answer sync preload publishes immediately so non-registered windows never stall on GC.
  event.returnValue = null
  const host = hosts.get(event.sender)
  if (!host || event.senderFrame !== event.sender.mainFrame) {
    return
  }
  if (
    !value ||
    !['light', 'dark'].includes(value.colorScheme) ||
    !value.tokens ||
    Object.values(value.tokens).some((token) => typeof token !== 'string')
  ) {
    return
  }
  const next = nativeChatVisualGuestTheme(value)
  if (next.css === host.theme?.css && next.colorScheme === host.theme.colorScheme) {
    return
  }
  host.theme = next
  for (const guest of host.guests.values()) {
    if (!guest.isDestroyed()) {
      browserSiteDisplayController.setGuestColorSchemeFallback(guest, host.theme.colorScheme)
      guest.send(NATIVE_CHAT_VISUAL_GUEST_THEME_UPDATE, host.theme)
    }
  }
}

function handleRead(event: IpcMainEvent): void {
  event.returnValue = null
  const guest = event.sender
  const hostContents = guest.hostWebContents
  const host = hostContents ? hosts.get(hostContents) : undefined
  if (
    !host ||
    !host.theme ||
    guest.isDestroyed() ||
    guest.getType() !== 'webview' ||
    event.senderFrame !== guest.mainFrame ||
    !isNativeChatVisualGuestLocation(
      event.senderFrame.url,
      nativeChatScratchRootFor(getProfileUserDataPath())
    )
  ) {
    return
  }
  browserSiteDisplayController.onGuestDocumentStart(guest, {
    url: event.senderFrame.url,
    profileId: localBrowserProfileIdForSession(guest.session),
    colorScheme: host.theme.colorScheme
  })
  host.guests.set(guest.id, guest)
  if (!host.watched.has(guest)) {
    host.watched.add(guest)
    guest.on('did-navigate', (_event, url) => {
      if (
        !isNativeChatVisualGuestLocation(url, nativeChatScratchRootFor(getProfileUserDataPath()))
      ) {
        browserSiteDisplayController.setGuestColorSchemeFallback(guest, undefined)
        host.guests.delete(guest.id)
      } else {
        browserSiteDisplayController.onMainFrameNavigationCommitted(guest.id)
      }
    })
    guest.once('destroyed', () => {
      browserSiteDisplayController.onGuestRetired(guest.id)
      host.guests.delete(guest.id)
    })
  }
  event.returnValue = host.theme
}

function ensureIpcHandlersInstalled(): void {
  if (ipcInstalled) {
    return
  }
  ipcInstalled = true
  ipcMain.on(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, handlePublish)
  ipcMain.on(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, handleRead)
}

function uninstallIpcHandlersIfEmpty(): void {
  if (!ipcInstalled || hosts.size > 0) {
    return
  }
  ipcInstalled = false
  ipcMain.removeListener(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, handlePublish)
  ipcMain.removeListener(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, handleRead)
}

/** Install before the host loads: one shared IPC handler answers every window without O(W) listeners. */
export function installNativeChatVisualGuestTheme(window: BrowserWindow): void {
  const contents = window.webContents
  if (hosts.has(contents)) {
    return
  }
  const state: HostVisualGuestThemeState = {
    theme: null,
    guests: new Map<number, WebContents>(),
    watched: new WeakSet<WebContents>()
  }
  hosts.set(contents, state)
  ensureIpcHandlersInstalled()
  contents.once('destroyed', () => {
    hosts.delete(contents)
    for (const guest of state.guests.values()) {
      browserSiteDisplayController.setGuestColorSchemeFallback(guest, undefined)
    }
    state.guests.clear()
    uninstallIpcHandlersIfEmpty()
  })
}
