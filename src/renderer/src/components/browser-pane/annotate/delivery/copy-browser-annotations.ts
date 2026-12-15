import { toast } from 'sonner'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'
import { copyFailedGrabToastMessage } from '../grab/grab-toast-messages'

export async function copyBrowserAnnotationsPrompt(
  prompt: string,
  onCopied: () => void
): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(prompt)
    onCopied()
    return true
  } catch (error) {
    toast.error(copyFailedGrabToastMessage(), {
      description: describeClipboardWriteFailure(error)
    })
    return false
  }
}
