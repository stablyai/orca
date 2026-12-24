import type { Translate } from '../../i18n/mobile-i18n'
import type { SignInResult } from '../phone-account'

/** What to say when a sign-in didn't finish; nothing when it did, or the person closed it. */
export function signInProblem(result: SignInResult, t: Translate): string | null {
  switch (result) {
    case 'signed-in':
    case 'cancelled':
      return null
    case 'company-required':
      return t('account.signIn.companyRequired', 'Your company only allows signing in with SSO.')
    case 'unknown-company':
      return t('account.workEmail.unknownCompany', 'This email isn’t set up for company sign-in.')
    case 'unreachable':
      return t('account.signIn.unreachable', 'Can’t reach Orca. Check your internet connection.')
    case 'failed':
      return t('account.signIn.failed', 'Couldn’t sign in. Please try again.')
  }
}
