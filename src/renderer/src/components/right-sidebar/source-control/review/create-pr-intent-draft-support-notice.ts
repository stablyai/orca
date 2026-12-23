import { translate } from '@/i18n/i18n'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'

export function createPrIntentDraftSupportNotice(): CreatePrIntentNotice {
  return {
    tone: 'destructive',
    message: translate(
      'sourceControl.createPrIntentDraftSupportUnconfirmed',
      'Draft support could not be confirmed. Refresh or update the host and retry, or use the PR composer to create a regular PR.'
    )
  }
}
