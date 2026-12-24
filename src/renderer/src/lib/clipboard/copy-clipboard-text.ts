import { toast } from 'sonner'
import { describeClipboardWriteFailure } from './clipboard-write-failure'

let latestCopy = 0

/** A copy waiting on its host must not overwrite a newer clipboard action. */
export function beginAsyncClipboardCopy(): () => boolean {
  const attempt = ++latestCopy
  return () => attempt === latestCopy
}

/** Write text to the clipboard; success feedback runs only after the write resolves, failures get a vetted error toast. */
export async function copyClipboardText(args: {
  text: string
  failureMessage: string
  successMessage?: string
}): Promise<boolean> {
  const isCurrent = beginAsyncClipboardCopy()
  try {
    await window.api.ui.writeClipboardText(args.text)
  } catch (error) {
    if (isCurrent()) {
      toast.error(args.failureMessage, { description: describeClipboardWriteFailure(error) })
    }
    return false
  }
  if (args.successMessage && isCurrent()) {
    toast.success(args.successMessage)
  }
  return true
}
