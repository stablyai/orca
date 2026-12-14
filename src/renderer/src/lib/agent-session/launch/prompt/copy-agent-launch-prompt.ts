import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'

/** Copy a fallback launch prompt to the clipboard, showing a vetted toast on write failure. */
export function copyAgentLaunchPrompt(text: string): Promise<boolean> {
  return window.api.ui.writeClipboardText(text).then(
    () => true,
    (error: unknown) => {
      toast.error(
        translate('auto.components.issueCopy.promptCopyFailed', 'Failed to copy prompt'),
        { description: describeClipboardWriteFailure(error) }
      )
      return false
    }
  )
}
