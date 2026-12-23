import type { IpcMainInvokeEvent } from 'electron'
import { isFullTrustRendererSender } from '../../ipc/renderer-requests/main-renderer-sender-trust'
import { senderIs } from '../app-window-registry'

export function isTrustedClipboardSender(event: IpcMainInvokeEvent): boolean {
  return isFullTrustRendererSender(event.sender)
}

export function assertTrustedClipboardSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedClipboardSender(event)) {
    throw new Error('Unauthorized clipboard IPC sender')
  }
}

export function assertTrustedClipboardTextSender(event: IpcMainInvokeEvent): void {
  // Dashboard popouts need text clipboard authority only; never extend it to images, files or remote operations.
  if (!isTrustedClipboardSender(event) && !senderIs(event.sender, 'dashboard')) {
    throw new Error('Unauthorized clipboard IPC sender')
  }
}
