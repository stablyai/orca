import { toast } from 'sonner'
import { describeClipboardWriteFailure } from './clipboard-write-failure'
import { beginAsyncClipboardCopy, currentClipboardCopy } from './clipboard-copy-order'

export { beginAsyncClipboardCopy }

/** Write text to the clipboard; success feedback runs only after the write resolves, failures get a vetted error toast. */
export async function copyClipboardText(args: {
  text: string
  failureMessage: string
  successMessage?: string
  isMounted?: () => boolean
}): Promise<boolean> {
  let isCurrent = beginAsyncClipboardCopy()
  try {
    const write = window.api.ui.writeClipboardText(args.text)
    isCurrent = currentClipboardCopy()
    await write
  } catch (error) {
    if (isCurrent() && (args.isMounted === undefined || args.isMounted())) {
      toast.error(args.failureMessage, { description: describeClipboardWriteFailure(error) })
    }
    return false
  }
  if (!isCurrent()) {
    return false
  }
  if (args.successMessage) {
    toast.success(args.successMessage)
  }
  return true
}
