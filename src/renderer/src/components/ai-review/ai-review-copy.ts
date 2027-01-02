import type {
  AiReviewRange,
  AiReviewReviewerState,
  AiReviewRunState,
  AiReviewSeverity
} from '#shared/ai-review/ai-review-types'
import type { Translate } from '@/i18n/use-translate'

export function aiReviewerStateLabel(state: AiReviewReviewerState, t: Translate): string {
  switch (state) {
    case 'queued':
      return t('aiReview.state.queued', 'Waiting')
    case 'running':
      return t('aiReview.state.running', 'Reviewing…')
    case 'done':
      return t('aiReview.state.done', 'Done')
    case 'failed':
      return t('aiReview.state.failed', 'Failed')
    case 'canceled':
      return t('aiReview.state.canceled', 'Canceled')
  }
}

export function aiReviewRunStateLabel(state: AiReviewRunState, t: Translate): string {
  switch (state) {
    case 'running':
      return t('aiReview.run.running', 'Review running')
    case 'done':
      return t('aiReview.run.done', 'Review finished')
    case 'interrupted':
      return t('aiReview.run.interrupted', 'Review interrupted; findings already written stay')
  }
}

export function aiReviewRangeText(range: AiReviewRange, t: Translate): string {
  switch (range.kind) {
    case 'uncommitted':
      return t('aiReview.range.uncommitted', 'Uncommitted changes')
    case 'branch':
      return t('aiReview.range.branch', 'Branch vs {{baseRef}}', { baseRef: range.baseRef })
    case 'snapshot':
      return t('aiReview.range.snapshot', 'Snapshot {{treeish}}', {
        treeish: range.treeish.slice(0, 12)
      })
  }
}

export function aiReviewSeverityLabel(severity: AiReviewSeverity, t: Translate): string {
  switch (severity) {
    case 'blocker':
      return t('aiReview.severity.blocker', 'Blocker')
    case 'should-fix':
      return t('aiReview.severity.shouldFix', 'Should fix')
    case 'nit':
      return t('aiReview.severity.nit', 'Nit')
    case 'note':
      return t('aiReview.severity.note', 'Note')
  }
}

/** Color is reserved for state: blockers read as errors, should-fix as warnings, the rest stay quiet. */
export function aiReviewSeverityClassName(severity: AiReviewSeverity): string {
  switch (severity) {
    case 'blocker':
      return 'text-destructive'
    case 'should-fix':
      return 'text-status-warning-text'
    case 'nit':
    case 'note':
      return 'text-muted-foreground'
  }
}
