import type { PRCheckRequestTexts } from '@/components/github/pr-check-request-context'
import { translate } from '@/i18n/i18n'

export const CHECK_REQUEST_TEXTS: PRCheckRequestTexts = {
  noDetails: () =>
    translate(
      'auto.components.GitHubItemDialog.e15a8b77ef',
      'No inline details are available for this check.'
    ),
  detailsFailed: () =>
    translate('auto.components.GitHubItemDialog.e45324fbed', 'Failed to load check details.')
}
