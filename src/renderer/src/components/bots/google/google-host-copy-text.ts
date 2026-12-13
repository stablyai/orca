// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY } from '../../../../../shared/host-copy/host-copy'

/** A Google sign-in code from the host in the UI language; null for any other code. */
export function googleHostCopyText(code: string, t: Translate): string | null {
  switch (code) {
    case 'googleSignInNetwork':
      return t('hostCopy.googleSignInNetwork', HOST_COPY.googleSignInNetwork)
    case 'googleSignInInvalidClient':
      return t('hostCopy.googleSignInInvalidClient', HOST_COPY.googleSignInInvalidClient)
    case 'googleSignInInvalidGrant':
      return t('hostCopy.googleSignInInvalidGrant', HOST_COPY.googleSignInInvalidGrant)
    case 'googleSignInRefused':
      return t('hostCopy.googleSignInRefused', HOST_COPY.googleSignInRefused)
    case 'googleSignInNoAccount':
      return t('hostCopy.googleSignInNoAccount', HOST_COPY.googleSignInNoAccount)
    case 'googleSignInNoRefreshToken':
      return t('hostCopy.googleSignInNoRefreshToken', HOST_COPY.googleSignInNoRefreshToken)
    case 'googleSignInSaveFailed':
      return t('hostCopy.googleSignInSaveFailed', HOST_COPY.googleSignInSaveFailed)
    case 'googleSignInExpired':
      return t('hostCopy.googleSignInExpired', HOST_COPY.googleSignInExpired)
    case 'googleSignInCancelled':
      return t('hostCopy.googleSignInCancelled', HOST_COPY.googleSignInCancelled)
    case 'googleSignInPortUnavailable':
      return t('hostCopy.googleSignInPortUnavailable', HOST_COPY.googleSignInPortUnavailable)
    case 'googleSignInFailed':
      return t('hostCopy.googleSignInFailed', HOST_COPY.googleSignInFailed)
    case 'googleSignInNotStarted':
      return t('hostCopy.googleSignInNotStarted', HOST_COPY.googleSignInNotStarted)
    default:
      return null
  }
}
