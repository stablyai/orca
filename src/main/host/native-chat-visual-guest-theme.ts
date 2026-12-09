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

type HostThemeState = {
  theme: NativeChatVisualGuestTheme | null
  guests: Map<number, WebContents>
  watched: WeakSet<WebContents>
}

const hosts = new Map<WebContents, HostThemeState>()

const publish = (event: IpcMainEvent, value: NativeChatVisualTheme): void => {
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

const read = (event: IpcMainEvent): void => {
  let reply: NativeChatVisualGuestTheme | null = null
  try {
    const guest = event.sender
    const host =
      !guest.isDestroyed() && guest.hostWebContents ? hosts.get(guest.hostWebContents) : undefined
    if (
      !host ||
      !host.theme ||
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
    reply = host.theme
  } finally {
    event.returnValue = reply
  }
}

/** Install before the host loads: an unanswered synchronous preload request blocks its guest. */
export function installNativeChatVisualGuestTheme(window: BrowserWindow): void {
  const hostWebContents = window.webContents
  if (hostWebContents.isDestroyed() || hosts.has(hostWebContents)) {
    return
  }
  const state: HostThemeState = {
    theme: null,
    guests: new Map<number, WebContents>(),
    watched: new WeakSet<WebContents>()
  }
  if (hosts.size === 0) {
    ipcMain.on(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, publish)
    ipcMain.on(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, read)
  }
  hosts.set(hostWebContents, state)
  hostWebContents.once('destroyed', () => {
    hosts.delete(hostWebContents)
    if (hosts.size === 0) {
      ipcMain.removeListener(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, publish)
      ipcMain.removeListener(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, read)
    }
    for (const guest of state.guests.values()) {
      browserSiteDisplayController.setGuestColorSchemeFallback(guest, undefined)
    }
    state.guests.clear()
  })
}
