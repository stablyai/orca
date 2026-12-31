import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export function notifyProjectMoveFailed(description?: string): void {
  toast.error(translate('auto.store.slices.repos.moveProjectFailed', 'Could not move project'), {
    description
  })
}
