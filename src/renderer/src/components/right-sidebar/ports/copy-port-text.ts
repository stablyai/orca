import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

export function copyPortText(text: string): Promise<boolean> {
  return copyClipboardText({
    text,
    failureMessage: translate('browser.grabToast.copyFailed', "Couldn't copy")
  })
}
