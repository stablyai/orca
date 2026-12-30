// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY } from '../../../../shared/host-copy/host-copy'

/** An Antigravity account code from the host in the UI language; null for any other code. */
export function antigravityHostCopyText(code: string, t: Translate): string | null {
  switch (code) {
    case 'antigravitySigningInSelectLater':
      return t(
        'hostCopy.antigravitySigningInSelectLater',
        HOST_COPY.antigravitySigningInSelectLater
      )
    case 'antigravityIdentifyUnreachable':
      return t('hostCopy.antigravityIdentifyUnreachable', HOST_COPY.antigravityIdentifyUnreachable)
    case 'antigravityKeychainUnanswered':
      return t('hostCopy.antigravityKeychainUnanswered', HOST_COPY.antigravityKeychainUnanswered)
    case 'antigravityKeychainDenied':
      return t('hostCopy.antigravityKeychainDenied', HOST_COPY.antigravityKeychainDenied)
    case 'antigravityKeychainShowDenied':
      return t('hostCopy.antigravityKeychainShowDenied', HOST_COPY.antigravityKeychainShowDenied)
    case 'antigravityMultipleSignInRequests':
      return t(
        'hostCopy.antigravityMultipleSignInRequests',
        HOST_COPY.antigravityMultipleSignInRequests
      )
    default:
      return null
  }
}
