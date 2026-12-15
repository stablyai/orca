import { toast } from 'sonner'
import { describeClipboardWriteFailure } from './clipboard-write-failure'

/** Write text to the clipboard; success feedback runs only after the write resolves, failures get a vetted error toast. */
export async function copyClipboardText(args: {
  text: string
  failureMessage: string
  successMessage?: string
}): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(args.text)
  } catch (error) {
    toast.error(args.failureMessage, { description: describeClipboardWriteFailure(error) })
    return false
  }
  if (args.successMessage) {
    toast.success(args.successMessage)
  }
  return true
}
