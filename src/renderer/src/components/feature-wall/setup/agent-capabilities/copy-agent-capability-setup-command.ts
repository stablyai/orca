import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

export function copyAgentCapabilitySetupCommand(command: string): Promise<boolean> {
  return copyClipboardText({
    text: command,
    failureMessage: translate('browser.grabToast.copyFailed', "Couldn't copy")
  })
}
