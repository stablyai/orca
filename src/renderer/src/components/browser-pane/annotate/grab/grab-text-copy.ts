import { SupersededClipboardWriteError } from '../../../../../../shared/clipboard/clipboard-text'
import type { BrowserGrabPayload } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { formatGrabPayloadsForClipboard } from '../../../../../../shared/browser/annotations/browser-element-clipboard'
import type { ShowGrabToast } from '../../describe-page/browser-page-types'
import { formatGrabPayloadAsText } from './GrabConfirmationSheet'
import {
  copiedElementsGrabToastMessage,
  copiedGrabToastMessage,
  copyFailedGrabToastMessage
} from './grab-toast-messages'

/** Copies one or more picked elements' text; Copied shows only once the clipboard has it. */
export function copyGrabPayloadsText(
  payloads: readonly BrowserGrabPayload[],
  showGrabToast: ShowGrabToast,
  copiedMessage?: string,
  onCopied?: () => void
): void {
  if (payloads.length === 0) {
    return
  }
  const anchor = payloads.at(-1)!
  const message =
    copiedMessage ??
    (payloads.length === 1
      ? copiedGrabToastMessage()
      : copiedElementsGrabToastMessage(payloads.length))
  const text =
    payloads.length === 1
      ? formatGrabPayloadAsText(payloads[0])
      : formatGrabPayloadsForClipboard(payloads)
  void window.api.ui.writeClipboardText(text).then(
    () => {
      onCopied?.()
      showGrabToast(message, 'success', anchor, true)
    },
    (error) => {
      if (!(error instanceof SupersededClipboardWriteError)) {
        showGrabToast(copyFailedGrabToastMessage(), 'error', anchor)
      }
    }
  )
}

/** Copies a pick's text; Copied shows only once the clipboard has it. */
export function copyGrabPayloadText(
  payload: BrowserGrabPayload,
  showGrabToast: ShowGrabToast,
  copiedMessage: string = copiedGrabToastMessage()
): void {
  copyGrabPayloadsText([payload], showGrabToast, copiedMessage)
}
