import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { CreateHostedReviewResult } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

export function notifyHostedReviewCandidate(
  result: CreateHostedReviewResult,
  worktreeId: string | null
): void {
  if (!result.ok && result.candidateReview?.url) {
    const url = result.candidateReview.url
    toast.error(result.error, {
      action: {
        label: translate('sourceControl.inspectMatchingDraft', 'Inspect matching draft'),
        onClick: () => openAppHttpLink(url, { worktreeId })
      }
    })
  }
}
