import type { Translate } from '../../i18n/mobile-i18n'
import type { SignInResult } from '../phone-account'

/** What to say when a sign-in didn't finish; nothing when it did, or the person closed it. */
export function signInProblem(
  result: SignInResult,
  t: Translate
): { title: string; message: string } | null {
  switch (result) {
    case 'signed-in':
    case 'cancelled':
      return null
    case 'company-required':
      return {
        title: t('account.signIn.companyRequiredTitle', 'Use company sign-in'),
        message: t(
          'account.signIn.companyRequiredMessage',
          'Your company only allows signing in with SSO.'
        )
      }
    case 'unknown-company':
      return {
        title: t('account.workEmail.unknownTitle', 'Company not found'),
        message: t(
          'account.workEmail.unknownMessage',
          'This email isn’t set up for company sign-in.'
        )
      }
    case 'unreachable':
      return {
        title: t('account.unreachableTitle', 'Can’t reach Orca'),
        message: t('account.unreachableMessage', 'Check your internet connection.')
      }
    case 'failed':
      return {
        title: t('account.signIn.failedTitle', 'Couldn’t sign in'),
        message: t('home.screen.tryAgain', 'Please try again.')
      }
  }
}
