import { toast } from 'sonner'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'

/** Write a skill path or share link to the clipboard, surfacing a vetted error toast on failure. */
export async function copySkillClipboardText(args: {
  text: string
  successMessage: string
  failureMessage: string
}): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(args.text)
    toast.success(args.successMessage)
    return true
  } catch (error) {
    toast.error(args.failureMessage, { description: describeClipboardWriteFailure(error) })
    return false
  }
}
