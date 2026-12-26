import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** Shows where a removal that dropped the row left sign-in files, and returns the rest of the reply.
 *  Shown before the reply applies: the account is gone even if applying it fails. */
export function takeCleanupWarning<T extends { cleanupWarning?: string }>({
  cleanupWarning,
  ...rest
}: T): Omit<T, 'cleanupWarning'> {
  if (cleanupWarning) {
    toast.warning(translate('accounts.removedWithLeftovers', 'Account removed with files left'), {
      description: cleanupWarning
    })
  }
  return rest
}
