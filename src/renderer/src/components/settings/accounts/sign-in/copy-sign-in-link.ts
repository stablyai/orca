import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'

export async function copySignInLink(link: string): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(link)
    return true
  } catch (error) {
    if (!isSupersededClipboardWriteError(error)) {
      toast.error(translate('accounts.claude.signInLinkCopyFailed', 'Could not copy the link.'))
    }
    return false
  }
}
