import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { copyFailedGrabToastMessage } from '../grab/grab-toast-messages'

export function copyBrowserAnnotationsPrompt(prompt: string, onCopied: () => void): Promise<void> {
  return copyClipboardText({ text: prompt, failureMessage: copyFailedGrabToastMessage() }).then(
    (copied) => {
      if (copied) {
        onCopied()
      }
    }
  )
}
