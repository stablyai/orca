import type { Translate } from '@/i18n/use-translate'
import type { ReviewerPickerListCopy } from './ReviewerPickerList'

export type ReviewersPanelCopy = {
  title: string
  reviewer: string
  inputPlaceholder: string
  list: ReviewerPickerListCopy
  suggestedNote: string
  requestReviewer: (login: string) => string
  unrequestReviewer: (login: string) => string
  loadingReviewers: string
  noReviewers: string
  removeReviewer: string
  removeReviewerNamed: (login: string) => string
  enterReviewer: string
  tooManyReviewers: string
  noRepoContext: string
  requestFailed: string
  reviewerRequested: string
  reviewersRequested: string
  removeFailed: string
  reviewerRemoved: string
  reviewersRemoved: string
}

/** Everything that differs between the item dialog's reviewers panel and the pull request page's. */
export type ReviewersPanelSurface = {
  copy: (t: Translate) => ReviewersPanelCopy
  /** `api-only` never falls back to the public github.com avatar. */
  rowAvatar: 'api-only' | 'github-user'
  /** Exposes the input as a combobox that owns the reviewer list. */
  comboboxSemantics: boolean
  disableRowsWhileSubmitting: boolean
  /** Guards with a ref, so two submits before a re-render can't both pass. */
  guardSubmitsBeforeRender: boolean
  recordFeatureInteraction: boolean
  logFailures: boolean
}
