import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY } from '#shared/host-copy/host-copy'

/** Null for any other code or a missing name, so the caller shows the host's English. */
export function branchSwitchHostCopyText(
  code: string,
  t: Translate,
  params?: Record<string, string>
): string | null {
  switch (code) {
    case 'branchNameInvalid':
      return t('gitGraph.invalidBranchName', HOST_COPY.branchNameInvalid)
    case 'branchNoLongerAvailable':
      return t('hostCopy.branchNoLongerAvailable', HOST_COPY.branchNoLongerAvailable)
    case 'branchRemotesUnreadable':
      return t('hostCopy.branchRemotesUnreadable', HOST_COPY.branchRemotesUnreadable)
    case 'branchRemoteNotConfigured':
      return t('hostCopy.branchRemoteNotConfigured', HOST_COPY.branchRemoteNotConfigured)
    case 'branchAlreadyExists':
      return typeof params?.branch === 'string'
        ? t('hostCopy.branchAlreadyExists', HOST_COPY.branchAlreadyExists, {
            branch: params.branch
          })
        : null
    case 'branchCheckedOutElsewhere':
      return typeof params?.path === 'string'
        ? t('hostCopy.branchCheckedOutElsewhere', HOST_COPY.branchCheckedOutElsewhere, {
            path: params.path
          })
        : null
    case 'branchTrackingNotFetched':
      return typeof params?.branch === 'string'
        ? t('hostCopy.branchTrackingNotFetched', HOST_COPY.branchTrackingNotFetched, {
            branch: params.branch
          })
        : null
    case 'branchTrackingBusy':
      return t('hostCopy.branchTrackingBusy', HOST_COPY.branchTrackingBusy)
    case 'branchSwitchFailed':
      return t('hostCopy.branchSwitchFailed', HOST_COPY.branchSwitchFailed)
    default:
      return null
  }
}
