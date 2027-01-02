import { translate } from '@/i18n/i18n'
import { hostCopyCodeText } from '@/lib/host-copy/host-copy-text'
import { hostAccountSignInFailureCopy } from '#shared/agent-accounts/host-account-sign-in-failure-copy'
import type { HostAccountSignInStatus } from '#shared/agent-accounts/host-account-sign-in-types'

export function hostAccountSignInFailureText(
  status: Pick<HostAccountSignInStatus, 'error' | 'errorCode' | 'errorParams'>
): string {
  return hostAccountSignInFailureCopy(
    status,
    translate,
    hostCopyCodeText(status.errorCode, translate, status.errorParams)
  )
}
