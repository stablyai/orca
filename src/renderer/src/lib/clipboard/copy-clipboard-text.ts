import { toast } from 'sonner'
import { describeClipboardWriteFailure } from './clipboard-write-failure'

/** Write text to the clipboard; success feedback runs only after the write resolves, failures get a vetted error toast. */
export async function copyClipboardText(args: {
  text: string
  failureMessage: string
  successMessage?: string
  writeText?: (text: string) => Promise<void>
}): Promise<boolean> {
  try {
    const writeText = args.writeText ?? window.api.ui.writeClipboardText
    await writeText(args.text)
  } catch (error) {
    toast.error(args.failureMessage, { description: describeClipboardWriteFailure(error) })
    return false
  }
  if (args.successMessage) {
    toast.success(args.successMessage)
  }
  return true
}
