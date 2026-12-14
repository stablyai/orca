import { toast } from 'sonner'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'

/** Write an AI Vault value to the clipboard, surfacing a vetted error toast on failure. */
export async function copyAiVaultClipboardText(args: {
  text: string
  successMessage: string
  failureMessage: string
}): Promise<void> {
  try {
    await window.api.ui.writeClipboardText(args.text)
    toast.success(args.successMessage)
  } catch (error) {
    toast.error(args.failureMessage, { description: describeClipboardWriteFailure(error) })
  }
}
