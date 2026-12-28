import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'

/** Copy a fallback launch prompt to the clipboard, showing a vetted toast on write failure. */
export async function copyAgentLaunchPrompt(text: string): Promise<void> {
  try {
    await window.api.ui.writeClipboardText(text)
  } catch (error) {
    toast.error(translate('auto.components.issueCopy.promptCopyFailed', 'Failed to copy prompt'), {
      description: describeClipboardWriteFailure(error)
    })
  }
}
