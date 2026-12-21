import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export async function copySignInLink(link: string): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(link)
    return true
  } catch {
    toast.error(translate('accounts.claude.signInLinkCopyFailed', 'Could not copy the link.'))
    return false
  }
}
