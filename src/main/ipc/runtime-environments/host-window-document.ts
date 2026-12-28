import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'

/** Whether an invoke came from a window's own document: no guest view, no subframe, no destroyed frame. */
export function isHostWindowDocument(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>
): boolean {
  return (
    !event.sender.isDestroyed() &&
    event.senderFrame !== null &&
    event.senderFrame === event.sender.mainFrame &&
    event.sender.getType() === 'window' &&
    BrowserWindow.fromWebContents(event.sender)?.webContents === event.sender
  )
}
