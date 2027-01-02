import type { PRCheckRequestTexts } from '@/components/github/pr-check-request-context'
import { translate } from '@/i18n/i18n'

export const CHECK_REQUEST_TEXTS: PRCheckRequestTexts = {
  noDetails: () =>
    translate(
      'auto.components.PullRequestPage.6b1d5ee3e4',
      'No inline details are available for this check.'
    ),
  detailsFailed: () =>
    translate('auto.components.PullRequestPage.e04c027d98', 'Failed to load check details.')
}
