import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

export async function copySignInLink(link: string, successMessage?: string): Promise<boolean> {
  return copyClipboardText({
    text: link,
    successMessage,
    failureMessage: translate('accounts.claude.signInLinkCopyFailed', 'Could not copy the link.')
  })
}
