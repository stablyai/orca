import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export async function copySignInLink(link: string): Promise<void> {
  try {
    await window.api.ui.writeClipboardText(link)
    toast.success(
      translate(
        'accounts.claude.signInLinkCopied',
        'Sign-in link copied. Open it in a private window to sign in with a different account.'
      )
    )
  } catch {
    toast.error(translate('accounts.claude.signInLinkCopyFailed', 'Could not copy the link.'))
  }
}
