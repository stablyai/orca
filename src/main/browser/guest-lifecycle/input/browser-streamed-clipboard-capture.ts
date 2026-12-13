import type { WebContents, WebFrameMain } from 'electron'
import {
  readStreamedBrowserClipboardText,
  STREAMED_BROWSER_CLIPBOARD_CHANNEL
} from '../../../../shared/browser/guest-lifecycle/browser-streamed-clipboard'

type ClipboardCapture = {
  frame: WebFrameMain
  url: string
  text?: string
}

const captures = new WeakMap<WebContents, ClipboardCapture | null>()

export function registerStreamedBrowserClipboard(guest: WebContents): void {
  captures.set(guest, null)
  guest.ipc.on(STREAMED_BROWSER_CLIPBOARD_CHANNEL, (event, text: unknown) => {
    const capture = captures.get(guest)
    if (
      !capture ||
      event.senderFrame !== capture.frame ||
      guest.mainFrame !== capture.frame ||
      capture.frame.url !== capture.url
    ) {
      event.returnValue = 'unhandled'
      return
    }
    const clipboardText = readStreamedBrowserClipboardText({ clipboardText: text })
    if (clipboardText === undefined) {
      event.returnValue = 'rejected'
      return
    }
    capture.text = clipboardText
    event.returnValue = 'captured'
  })
}

export function beginStreamedBrowserClipboardCapture(guest: WebContents):
  | {
      result: () => { clipboardText?: string }
      close: () => void
    }
  | undefined {
  if (captures.get(guest) !== null) {
    return
  }
  const frame = guest.mainFrame
  const capture: ClipboardCapture = { frame, url: frame.url }
  captures.set(guest, capture)
  return {
    result: () => (capture.text === undefined ? {} : { clipboardText: capture.text }),
    close: () => {
      captures.set(guest, null)
    }
  }
}
