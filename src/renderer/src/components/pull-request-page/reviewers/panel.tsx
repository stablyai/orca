import React from 'react'
import {
  ReviewersPanel,
  type ReviewersPanelProps
} from '@/components/github/reviewers/ReviewersPanel'
import type {
  ReviewersPanelCopy,
  ReviewersPanelSurface
} from '@/components/github/reviewers/reviewers-panel-surface'
import type { Translate } from '@/i18n/use-translate'
import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'

const copy = (t: Translate): ReviewersPanelCopy => ({
  title: t('auto.components.PullRequestPage.00d3be6bcd', 'Reviewers'),
  reviewer: t('auto.components.PullRequestPage.a04c137bb7', 'Reviewer'),
  inputPlaceholder: t('auto.components.PullRequestPage.3bde131f49', 'Type or choose a user'),
  list: {
    loading: t('auto.components.PullRequestPage.57750f4a8c', 'Loading...'),
    suggestions: t('auto.components.PullRequestPage.828f045847', 'Suggestions'),
    everyoneElse: t('auto.components.PullRequestPage.2760fa29a4', 'Everyone else'),
    noMatches: t('auto.components.PullRequestPage.5ad00c7a0e', 'No matching reviewers.'),
    openDetails: t(
      'auto.components.PullRequestPage.56ec6eafb7',
      'Open the PR details to view current reviewers.'
    )
  },
  suggestedNote: t('auto.components.PullRequestPage.f4a4b3fd9f', 'Recently edited these files'),
  requestReviewer: (login) =>
    t('auto.components.PullRequestPage.41d275d3ec', 'Request reviewer {{value0}}', {
      value0: login
    }),
  unrequestReviewer: (login) =>
    t('auto.components.PullRequestPage.36b514a457', 'Unrequest reviewer {{value0}}', {
      value0: login
    }),
  loadingReviewers: t('auto.components.PullRequestPage.acbd110867', 'Loading reviewers'),
  noReviewers: t('auto.components.PullRequestPage.d10b6d5209', 'No reviewers requested.'),
  removeReviewer: t('auto.components.PullRequestPage.7f964a365a', 'Remove reviewer'),
  removeReviewerNamed: (login) =>
    t('auto.components.PullRequestPage.ae9a38fd4a', 'Remove reviewer {{value0}}', {
      value0: login
    }),
  enterReviewer: t('auto.components.PullRequestPage.dace0d1a9f', 'Enter a reviewer'),
  tooManyReviewers: t(
    'auto.components.PullRequestPage.8f369a6b6b',
    'You can request up to 15 reviewers'
  ),
  noRepoContext: t(
    'auto.components.PullRequestPage.1ae11c905c',
    'No repo context available for this pull request.'
  ),
  requestFailed: t('auto.components.PullRequestPage.2560588245', 'Failed to request reviewer'),
  reviewerRequested: t('auto.components.PullRequestPage.03282ff3b9', 'Reviewer requested'),
  reviewersRequested: t('auto.components.PullRequestPage.102d3d177f', 'Reviewers requested'),
  removeFailed: t('auto.components.PullRequestPage.c798fa0ec7', 'Failed to remove reviewer'),
  reviewerRemoved: t('auto.components.PullRequestPage.2c1d93da43', 'Reviewer removed'),
  reviewersRemoved: t('auto.components.PullRequestPage.1e6d089420', 'Reviewers removed')
})

const PULL_REQUEST_PAGE_SURFACE: ReviewersPanelSurface = {
  copy,
  rowAvatar: 'github-user',
  comboboxSemantics: true,
  disableRowsWhileSubmitting: true,
  guardSubmitsBeforeRender: true,
  recordFeatureInteraction: false,
  logFailures: true
}

export function PRReviewersPanel(props: ReviewersPanelProps): React.JSX.Element {
  const { item, sourceContext } = props
  const ownerTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId ?? null, sourceContext))
  )
  return <ReviewersPanel {...props} ownerTarget={ownerTarget} surface={PULL_REQUEST_PAGE_SURFACE} />
}
