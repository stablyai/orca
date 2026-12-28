import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** A link or bot open this window accepted, whose handler could not load. */
export function showOpenRequestFailedToast(id = 'open-request-failed'): void {
  toast.error(translate('links.openRequestFailed', "Orca couldn't open that. Try again."), {
    id
  })
}
