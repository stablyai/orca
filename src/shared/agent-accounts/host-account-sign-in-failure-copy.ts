import type { CopyTranslate } from '../i18n/english-translate'
import {
  HOST_ACCOUNT_SIGN_IN_FAILURE_COPY as FAILURE_EN,
  type HostAccountSignInFailureCode,
  type HostAccountSignInStatus
} from './host-account-sign-in-types'

/** The host's failure in the reader's language; the login's own (uncoded) errors stay verbatim.
 *  Desktop and mobile each pass their own translator and their host copy for the code, if any. */
export function hostAccountSignInFailureCopy(
  { error, errorCode }: Pick<HostAccountSignInStatus, 'error' | 'errorCode'>,
  t: CopyTranslate,
  hostCopy: string | null
): string {
  const copy: Record<HostAccountSignInFailureCode, string> = {
    ownerSilent: t('accounts.hostSignIn.errors.ownerSilent', FAILURE_EN.ownerSilent),
    superseded: t('accounts.hostSignIn.errors.superseded', FAILURE_EN.superseded),
    noPrompt: t('accounts.hostSignIn.errors.noPrompt', FAILURE_EN.noPrompt)
  }
  return (
    new Map(Object.entries(copy)).get(errorCode ?? '') ||
    hostCopy ||
    error ||
    t('accounts.hostSignIn.errors.failed', 'Sign-in failed. Try again.')
  )
}
