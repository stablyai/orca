import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  isFullTrustRendererSender,
  isRegisteredAppWindowSender
} from '../renderer-requests/main-renderer-sender-trust'

type WindowInvoke = Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>

/** Whether an invoke came from a window's own document: no guest view, no subframe, no destroyed frame. */
export function isHostWindowDocument(event: WindowInvoke): boolean {
  return (
    !event.sender.isDestroyed() &&
    event.senderFrame !== null &&
    event.senderFrame === event.sender.mainFrame &&
    event.sender.getType() === 'window' &&
    BrowserWindow.fromWebContents(event.sender)?.webContents === event.sender
  )
}

/** A full app window's own document; excludes the Space and dashboard companions. */
export function isFullTrustDocument(event: WindowInvoke): boolean {
  return isHostWindowDocument(event) && isFullTrustRendererSender(event.sender)
}

/** Any registered Orca window's own document, companions included. */
export function isAppWindowDocument(event: WindowInvoke): boolean {
  return isHostWindowDocument(event) && isRegisteredAppWindowSender(event.sender)
}
