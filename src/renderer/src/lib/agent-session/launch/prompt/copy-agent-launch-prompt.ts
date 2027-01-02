import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

/** Copy a fallback launch prompt to the clipboard, showing a vetted toast on write failure. */
export async function copyAgentLaunchPrompt(text: string): Promise<boolean> {
  return copyClipboardText({
    text,
    failureMessage: translate('auto.components.issueCopy.promptCopyFailed', 'Failed to copy prompt')
  })
}
