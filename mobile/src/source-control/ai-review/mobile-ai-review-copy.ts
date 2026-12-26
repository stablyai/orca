import type {
  AiReviewReviewerState,
  AiReviewSeverity
} from '../../../../src/shared/ai-review/ai-review-types'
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
