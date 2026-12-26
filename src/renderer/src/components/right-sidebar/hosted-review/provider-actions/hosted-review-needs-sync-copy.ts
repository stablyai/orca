import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
import {
  isBehindOnlyUpstream,
  shouldForcePushWithLeaseForUpstream
} from '../../../../../../shared/git/remotes/git-upstream-status'
import type { Translate } from '@/i18n/use-translate'

/** Name the step the commit area offers: Force Push for a rebased branch, Pull when only behind, else Sync. */
export function needsSyncDetail(
  upstreamStatus: GitUpstreamStatus | undefined,
  vars: { reviewLabel: string },
  t: Translate
): string {
  if (shouldForcePushWithLeaseForUpstream(upstreamStatus)) {
    return t(
      'sourceControl.createReviewFailure.needsForcePush',
      'force push your rebased branch first, then create the {{reviewLabel}}.',
      vars
    )
  }
  if (isBehindOnlyUpstream(upstreamStatus)) {
    return t(
      'sourceControl.createReviewFailure.needsPull',
      'pull the latest commits first, then create the {{reviewLabel}}.',
      vars
    )
  }
  return t(
    'sourceControl.createReviewFailure.needsSync',
    'sync this branch before creating a {{reviewLabel}}.',
    vars
  )
}
