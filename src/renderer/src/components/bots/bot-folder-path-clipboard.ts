import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'

export async function copyBotFolderPath(
  folderPath: string,
  options?: { successMessage?: string }
): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(folderPath)
    if (options?.successMessage) {
      toast.success(options.successMessage)
    }
    return true
  } catch (error) {
    toast.error(
      translate('auto.components.skills.skillBackupRefusal.copyFailed', "Couldn't copy the path."),
      { description: describeClipboardWriteFailure(error) }
    )
    return false
  }
}
