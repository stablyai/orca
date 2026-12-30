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
  title: t('auto.components.GitHubItemDialog.dc8a092c57', 'Reviewers'),
  reviewer: t('auto.components.GitHubItemDialog.934add88b6', 'Reviewer'),
  inputPlaceholder: t('auto.components.GitHubItemDialog.bb42774171', 'Type or choose a user'),
  list: {
    loading: t('auto.components.GitHubItemDialog.a98433e73d', 'Loading...'),
    suggestions: t('auto.components.GitHubItemDialog.c2b21818e1', 'Suggestions'),
    everyoneElse: t('auto.components.GitHubItemDialog.1ffce94a8b', 'Everyone else'),
    noMatches: t('auto.components.GitHubItemDialog.70e84e3d0b', 'No matching reviewers.'),
    openDetails: t(
      'auto.components.GitHubItemDialog.3f79ffc8b7',
      'Open the PR details to view current reviewers.'
    )
  },
  suggestedNote: t('auto.components.GitHubItemDialog.e3243d9376', 'Recently edited these files'),
  requestReviewer: (login) =>
    t('auto.components.GitHubItemDialog.8c45901789', 'Request reviewer {{value0}}', {
      value0: login
    }),
  unrequestReviewer: (login) =>
    t('auto.components.GitHubItemDialog.fedc09eeb9', 'Unrequest reviewer {{value0}}', {
      value0: login
    }),
  loadingReviewers: t('auto.components.GitHubItemDialog.6a45771d47', 'Loading reviewers'),
  noReviewers: t('auto.components.GitHubItemDialog.36f9ac4a47', 'No reviewers requested.'),
  removeReviewer: t('auto.components.GitHubItemDialog.5c1c973855', 'Remove reviewer'),
  removeReviewerNamed: (login) =>
    t('auto.components.GitHubItemDialog.8b15a5e91c', 'Remove reviewer {{value0}}', {
      value0: login
    }),
  enterReviewer: t('auto.components.GitHubItemDialog.94ab23a9f9', 'Enter a reviewer'),
  tooManyReviewers: t(
    'auto.components.GitHubItemDialog.12e761610e',
    'You can request up to 15 reviewers'
  ),
  noRepoContext: t(
    'auto.components.GitHubItemDialog.b4af16bf43',
    'No repo context available for this pull request.'
  ),
  requestFailed: t('auto.components.GitHubItemDialog.c42d942b75', 'Failed to request reviewer'),
  reviewerRequested: t('auto.components.GitHubItemDialog.ea985e657f', 'Reviewer requested'),
  reviewersRequested: t('auto.components.GitHubItemDialog.c016e4bac3', 'Reviewers requested'),
  removeFailed: t('auto.components.GitHubItemDialog.73487fb975', 'Failed to remove reviewer'),
  reviewerRemoved: t('auto.components.GitHubItemDialog.69515bff81', 'Reviewer removed'),
  reviewersRemoved: t('auto.components.GitHubItemDialog.2e69540652', 'Reviewers removed')
})

const ITEM_DIALOG_SURFACE: ReviewersPanelSurface = {
  copy,
  rowAvatar: 'api-only',
  comboboxSemantics: false,
  disableRowsWhileSubmitting: false,
  guardSubmitsBeforeRender: false,
  recordFeatureInteraction: true,
  logFailures: false
}

export function PRReviewersPanel(props: ReviewersPanelProps): React.JSX.Element {
  const { item, sourceContext } = props
  const ownerTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId ?? null, sourceContext))
  )
  return <ReviewersPanel {...props} ownerTarget={ownerTarget} surface={ITEM_DIALOG_SURFACE} />
}
