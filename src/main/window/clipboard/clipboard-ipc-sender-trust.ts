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

// Dashboard popouts need text clipboard authority only; never extend it to images, files or remote operations.
export function isTrustedClipboardTextSender(event: IpcMainInvokeEvent): boolean {
  return isTrustedClipboardSender(event) || senderIs(event.sender, 'dashboard')
}

export function assertTrustedClipboardTextSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedClipboardTextSender(event)) {
    throw new Error('Unauthorized clipboard IPC sender')
  }
}
