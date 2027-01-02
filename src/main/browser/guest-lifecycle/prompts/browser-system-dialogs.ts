import { ipcMain, webContents, webFrameMain, type Session } from 'electron'
import {
  BROWSER_AGENT_LEAD_CHANNEL,
  BROWSER_AGENT_LEAD_QUERY_CHANNEL,
  BROWSER_PRINT_REFUSED_CHANNEL,
  BROWSER_PRINTS_HERE_CHANNEL,
  BROWSER_SYSTEM_DIALOGS_PRELOAD_FILE
} from '#shared/browser/guest-lifecycle/browser-system-dialogs'
import {
  STREAMED_BROWSER_CLIPBOARD_ACK_CHANNEL,
  STREAMED_BROWSER_CLIPBOARD_CHANNEL,
  STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL
} from '#shared/browser/guest-lifecycle/browser-streamed-clipboard'
import {
  handleStreamedBrowserClipboardAck,
  setBrowserClipboardFrameResolver,
  setBrowserClipboardServerPageCheck,
  shouldEnableStreamedBrowserClipboardOnFrameQuery
} from '../input/browser-streamed-clipboard-arming'
import { handleStreamedBrowserClipboardIpc } from '../input/browser-streamed-clipboard-capture'
import {
  registerBrowserSessionFramePreload,
  unregisterBrowserSessionFramePreload
} from '../../sessions/browser-session-frame-preloads'
import {
  listBrowserRouteGuestPopups,
  resolveBrowserRouteGuestPopupOpener
} from '../../routing/guest-authority/browser-route-guest-popup-ownership'
import { browserManager } from '../manager/browser-manager'
import { cancelBrowserPasskeyRequests } from '../../webauthn/browser-passkey-requests'

const PRELOAD_ID = 'orca-browser-system-dialogs'

/** Watches the session's pages for passkey requests and print dialogs, which Electron doesn't report. */
export function watchBrowserSystemDialogs(browserSession: Session): void {
  if (
    !registerBrowserSessionFramePreload(
      browserSession,
      PRELOAD_ID,
      BROWSER_SYSTEM_DIALOGS_PRELOAD_FILE
    )
  ) {
    console.warn('[browser] System dialog preload is missing')
  }
}

export function unwatchBrowserSystemDialogs(browserSession: Session): void {
  unregisterBrowserSessionFramePreload(browserSession, PRELOAD_ID)
}

/** Keeps every watched page's frames told whether the agent leads it; once per app. */
export function listenForBrowserSystemDialogs(): void {
  const isRemoteOffscreenSender = (sender: Electron.WebContents): boolean =>
    sender.isDestroyed() || sender.getType() === 'remote'

  ipcMain.on(BROWSER_AGENT_LEAD_QUERY_CHANNEL, (event) => {
    if (isRemoteOffscreenSender(event.sender)) {
      return
    }
    const guestId = event.sender.id
    event.reply(BROWSER_AGENT_LEAD_CHANNEL, browserManager.control.isAgentLedGuest(guestId))
    event.reply(BROWSER_PRINTS_HERE_CHANNEL, !browserManager.isListedAsServerPage(guestId))
    let senderFrame: Electron.WebFrameMain | null = null
    try {
      senderFrame = event.senderFrame ?? null
    } catch {}
    if (shouldEnableStreamedBrowserClipboardOnFrameQuery(guestId, senderFrame)) {
      event.reply(STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL, true)
    }
  })
  ipcMain.on(STREAMED_BROWSER_CLIPBOARD_ACK_CHANNEL, (event, ackId: unknown) => {
    if (isRemoteOffscreenSender(event.sender)) {
      return
    }
    handleStreamedBrowserClipboardAck(event, ackId)
  })
  ipcMain.handle(STREAMED_BROWSER_CLIPBOARD_CHANNEL, (event, payload: unknown) => {
    if (isRemoteOffscreenSender(event.sender)) {
      return false
    }
    return handleStreamedBrowserClipboardIpc(event, payload)
  })
  setBrowserClipboardServerPageCheck((guestWebContentsId) =>
    browserManager.isListedAsServerPage(guestWebContentsId)
  )
  setBrowserClipboardFrameResolver(
    (processId, routingId) => webFrameMain.fromId(processId, routingId) ?? null
  )
  ipcMain.on(BROWSER_PRINT_REFUSED_CHANNEL, (event) => {
    if (isRemoteOffscreenSender(event.sender)) {
      return
    }
    const frame = event.senderFrame ?? null
    browserManager.control.reportHeldPrint(event.sender.id, frame, frame?.origin ?? '')
  })
  browserManager.control.setAgentLeadListener((guestWebContentsId, led) => {
    // SSH route popups follow their opener's lead.
    const routePopups = listBrowserRouteGuestPopups().filter(
      (popupId) => resolveBrowserRouteGuestPopupOpener(popupId) === guestWebContentsId
    )
    for (const id of [guestWebContentsId, ...routePopups]) {
      publishToGuestFrames(id, BROWSER_AGENT_LEAD_CHANNEL, led)
      // A passkey request held from Windows Hello for the agent can't resume; cancelling it lets
      // the page offer its own retry to the user who just came back.
      if (!led && process.platform === 'win32') {
        cancelBrowserPasskeyRequests(id)
      }
    }
  })
}

function publishToGuestFrames(guestWebContentsId: number, channel: string, value: boolean): void {
  try {
    const guest = webContents.fromId(guestWebContentsId)
    if (!guest || guest.isDestroyed()) {
      return
    }
    for (const frame of guest.mainFrame.framesInSubtree) {
      frame.send(channel, value)
    }
  } catch {
    // Best-effort: a guest or frame torn down mid-walk has no dialog left to guard.
  }
}
