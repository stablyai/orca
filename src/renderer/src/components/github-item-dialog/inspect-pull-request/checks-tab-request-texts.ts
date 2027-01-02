import type { PRCheckRequestTexts } from '@/components/github/pr-check-request-context'
import { translate } from '@/i18n/i18n'

export const CHECK_REQUEST_TEXTS: PRCheckRequestTexts = {
  noDetails: () =>
    translate(
      'auto.components.GitHubItemDialog.e15a8b77ef',
      'No inline details are available for this check.'
    ),
  detailsFailed: () =>
    translate('auto.components.GitHubItemDialog.e45324fbed', 'Failed to load check details.'),
  refreshNeedsRepository: () =>
    translate(
      'auto.components.GitHubItemDialog.e7007aa1d8',
      'Unable to refresh checks without a repository path.'
    ),
  refreshFailed: () =>
    translate('auto.components.GitHubItemDialog.0bbdc673c1', 'Failed to refresh checks'),
  rerunRequested: () =>
    translate('auto.components.GitHubItemDialog.ddafe851e1', 'Check rerun requested'),
  rerunsRequested: () =>
    translate('auto.components.GitHubItemDialog.e463ec935f', 'Check reruns requested'),
  rerunFailed: () =>
    translate('auto.components.GitHubItemDialog.9e7c221b8d', 'Failed to rerun checks')
}
