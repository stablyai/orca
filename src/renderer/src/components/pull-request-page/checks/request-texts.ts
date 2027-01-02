import type { PRCheckRequestTexts } from '@/components/github/pr-check-request-context'
import { translate } from '@/i18n/i18n'

export const CHECK_REQUEST_TEXTS: PRCheckRequestTexts = {
  noDetails: () =>
    translate(
      'auto.components.PullRequestPage.6b1d5ee3e4',
      'No inline details are available for this check.'
    ),
  detailsFailed: () =>
    translate('auto.components.PullRequestPage.e04c027d98', 'Failed to load check details.'),
  refreshNeedsRepository: () =>
    translate(
      'auto.components.PullRequestPage.c057f2fcb0',
      'Unable to refresh checks without a repository path.'
    ),
  refreshFailed: () =>
    translate('auto.components.PullRequestPage.246b2c6456', 'Failed to refresh checks'),
  rerunRequested: () =>
    translate('auto.components.PullRequestPage.5963a6a852', 'Check rerun requested'),
  rerunsRequested: () =>
    translate('auto.components.PullRequestPage.18f2af42ac', 'Check reruns requested'),
  rerunFailed: () =>
    translate('auto.components.PullRequestPage.788a782bb0', 'Failed to rerun checks')
}
