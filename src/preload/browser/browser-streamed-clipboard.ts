import type { ContextBridge, IpcRenderer } from 'electron'
import {
  STREAMED_BROWSER_CLIPBOARD_CHANNEL,
  STREAMED_BROWSER_CLIPBOARD_MAX_BYTES
} from '../../shared/browser/guest-lifecycle/browser-streamed-clipboard'

type ClipboardCaptureResult = 'captured' | 'rejected' | 'unhandled'

function installClipboardWriteCapture(capture: (text: string) => ClipboardCaptureResult): void {
  const clipboard = navigator.clipboard
  if (!clipboard || !Object.isExtensible(clipboard)) {
    return
  }
  const originalWrite = clipboard.writeText
  Object.defineProperty(clipboard, 'writeText', {
    configurable: true,
    writable: true,
    async value(this: Clipboard, text: string) {
      if (this !== clipboard || typeof text !== 'string') {
        return originalWrite.call(this, text)
      }
      const result = capture(text)
      if (result === 'rejected') {
        throw new DOMException('Clipboard text exceeds the streamed copy limit.', 'NotAllowedError')
      }
      if (result !== 'captured') {
        return originalWrite.call(this, text)
      }
    }
  })
}

export function installStreamedBrowserClipboard(
  contextBridge: Pick<ContextBridge, 'executeInMainWorld'>,
  ipcRenderer: Pick<IpcRenderer, 'sendSync'>
): void {
  const capture = (text: string): ClipboardCaptureResult => {
    const policy = (
      document as Document & { featurePolicy?: { allowsFeature(name: string): boolean } }
    ).featurePolicy
    if (
      !window.isSecureContext ||
      !navigator.userActivation.isActive ||
      !policy?.allowsFeature('clipboard-write')
    ) {
      return 'unhandled'
    }
    // Fence payload size before it crosses into the main process.
    const result: unknown = ipcRenderer.sendSync(
      STREAMED_BROWSER_CLIPBOARD_CHANNEL,
      text.length <= STREAMED_BROWSER_CLIPBOARD_MAX_BYTES ? text : null
    )
    return result === 'captured' || result === 'rejected' ? result : 'unhandled'
  }
  contextBridge.executeInMainWorld({ func: installClipboardWriteCapture, args: [capture] })
}
