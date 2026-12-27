import type { Translate } from '../../../i18n/mobile-i18n'
import { hostedReviewCopy } from './hosted-review-copy'
import type { MobileHostedReviewCreateFailed } from './hosted-review-reply-schema'

type CreateFailure = Pick<MobileHostedReviewCreateFailed, 'error' | 'reason'>

/** The text after "Create PR failed:" for a reason the phone words itself; null keeps the host's English. */
export function hostedReviewCreateFailureDetail(reply: CreateFailure, t: Translate): string | null {
  switch (reply.reason) {
    case 'base_and_title_required':
      return t(
        'sourceControl.createReviewFailure.baseAndTitleRequired',
        'base branch and title are required.'
      )
    case undefined:
    default:
      return null
  }
}

/** A create failure in the phone's language; a missing or unknown reason shows the host's `error`. */
export function hostedReviewCreateFailureText(
  reply: CreateFailure,
  provider: string | undefined,
  t: Translate
): string {
  const detail = hostedReviewCreateFailureDetail(reply, t)
  return detail === null
    ? reply.error
    : t(
        'sourceControl.createReviewFailure.withDetail',
        'Create {{shortLabel}} failed: {{detail}}',
        {
          shortLabel: hostedReviewCopy(provider, t).shortLabel,
          detail
        }
      )
}
