import { translate } from '@/i18n/i18n'
import { hostCopyCodeText } from '@/lib/host-copy/host-copy-text'
import {
  HOST_ACCOUNT_SIGN_IN_FAILURE_COPY as FAILURE_EN,
  type HostAccountSignInFailureCode,
  type HostAccountSignInStatus
} from '../../../../../shared/agent-accounts/host-account-sign-in-types'

const FAILURE_COPY: Record<HostAccountSignInFailureCode, () => string> = {
  ownerSilent: () => translate('accounts.hostSignIn.errors.ownerSilent', FAILURE_EN.ownerSilent),
  superseded: () => translate('accounts.hostSignIn.errors.superseded', FAILURE_EN.superseded),
  noPrompt: () => translate('accounts.hostSignIn.errors.noPrompt', FAILURE_EN.noPrompt)
}

function isHostAccountSignInFailureCode(code: unknown): code is HostAccountSignInFailureCode {
  return typeof code === 'string' && Object.hasOwn(FAILURE_COPY, code)
}

/** The host's failure in the UI language; the login's own (uncoded) errors stay verbatim. */
export function hostAccountSignInFailureText(
  status: Pick<HostAccountSignInStatus, 'error' | 'errorCode' | 'errorParams'>
): string {
  if (isHostAccountSignInFailureCode(status.errorCode)) {
    return FAILURE_COPY[status.errorCode]()
  }
  return (
    hostCopyCodeText(status.errorCode, translate, status.errorParams) ??
    status.error ??
    translate('accounts.hostSignIn.errors.failed', 'Sign-in failed. Try again.')
  )
}
