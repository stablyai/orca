import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'

export async function copyChecksPanelText(text: string, onCopied: () => void): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(text)
    onCopied()
    return true
  } catch (error) {
    toast.error(translate('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy"), {
      description: describeClipboardWriteFailure(error)
    })
    return false
  }
}
