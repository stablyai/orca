import type {
  AiReviewNoteTag,
  AiReviewRange,
  AiReviewReviewerState,
  AiReviewSeverity
} from '#shared/ai-review/ai-review-types'
import type { Translate } from '../../i18n/mobile-i18n'

export function mobileAiReviewerStateLabel(state: AiReviewReviewerState, t: Translate): string {
  switch (state) {
    case 'queued':
      return t('sourceControl.aiReview.stateQueued', 'Waiting')
    case 'running':
      return t('sourceControl.aiReview.stateRunning', 'Reviewing…')
    case 'done':
      return t('sourceControl.aiReview.stateDone', 'Done')
    case 'failed':
      return t('sourceControl.aiReview.stateFailed', 'Failed')
    case 'canceled':
      return t('sourceControl.aiReview.stateCanceled', 'Canceled')
  }
}

export function mobileAiReviewSeverityLabel(severity: AiReviewSeverity, t: Translate): string {
  switch (severity) {
    case 'blocker':
      return t('sourceControl.aiReview.severityBlocker', 'Blocker')
    case 'should-fix':
      return t('sourceControl.aiReview.severityShouldFix', 'Should fix')
    case 'nit':
      return t('sourceControl.aiReview.severityNit', 'Nit')
    case 'note':
      return t('sourceControl.aiReview.severityNote', 'Note')
  }
}

export function mobileAiReviewRangeLabel(range: AiReviewRange, t: Translate): string {
  switch (range.kind) {
    case 'uncommitted':
      return t('sourceControl.aiReview.uncommitted', 'Uncommitted')
    case 'branch':
      return t('sourceControl.aiReview.branch', 'Branch vs {{baseRef}}', { baseRef: range.baseRef })
    case 'snapshot':
      return t('sourceControl.aiReview.snapshot', 'Snapshot {{treeish}}', {
        treeish: range.treeish.slice(0, 12)
      })
  }
}

/** The finding's reviewer and every reviewer that joined it on the same lines. */
export function mobileAiReviewReviewersLabel(
  tag: AiReviewNoteTag | undefined,
  t: Translate
): string {
  const others = (tag?.also ?? []).map((entry) => entry.reviewerLabel)
  return tag && others.length
    ? t('sourceControl.aiReview.reviewersWithOthers', '{{reviewer}}, also {{others}}', {
        reviewer: tag.reviewerLabel,
        others: others.join(', ')
      })
    : (tag?.reviewerLabel ?? '')
}
