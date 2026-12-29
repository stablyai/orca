import { translate } from '@/i18n/i18n'
import { copyClipboardText } from './copy-clipboard-text'

export function copyPathText(path: string, successMessage?: string): Promise<boolean> {
  return copyClipboardText({
    text: path,
    successMessage,
    failureMessage: translate(
      'auto.components.skills.skillBackupRefusal.copyFailed',
      "Couldn't copy the path."
    )
  })
}
