import {
  ACCOUNT_SIGN_IN_HOST_COPY as COPY,
  CODEX_PINNED_PROVIDER_MESSAGE
} from '../../../../src/shared/host-copy/account-sign-in-host-copy'
import type { Translate } from '../../i18n/mobile-i18n'

/** A failed Claude or Codex sign-in's code in the phone's language; null for any other code or a
 *  missing param. Codex's copied-link failures stay out: only the desktop copies that link. */
export function accountSignInHostCopyText(
  code: string,
  t: Translate,
  params?: Record<string, string>
): string | null {
  switch (code) {
    case 'codexCliNotFound':
      return t('hostCopy.codexCliNotFound', COPY.codexCliNotFound)
    case 'codexCliCannotRun':
      return t('hostCopy.codexCliCannotRun', COPY.codexCliCannotRun)
    case 'codexLoginExited':
      return typeof params?.code === 'string'
        ? t('hostCopy.codexLoginExited', COPY.codexLoginExited, { code: params.code })
        : null
    case 'codexLoginExitedWithoutCode':
      return t('hostCopy.codexLoginExitedWithoutCode', COPY.codexLoginExitedWithoutCode)
    case 'codexLoginWithoutEmail':
      return t('hostCopy.codexLoginWithoutEmail', COPY.codexLoginWithoutEmail)
    case 'codexCustomProviderPinned':
      return typeof params?.provider === 'string'
        ? t('hostCopy.codexCustomProviderPinned', CODEX_PINNED_PROVIDER_MESSAGE, {
            provider: params.provider
          })
        : null
    case 'codexSignInTimedOut':
      return t('hostCopy.codexSignInTimedOut', COPY.codexSignInTimedOut)
    case 'codexSignInClosedEarly':
      return t('hostCopy.codexSignInClosedEarly', COPY.codexSignInClosedEarly)
    case 'claudeCliNotFound':
      return t('hostCopy.claudeCliNotFound', COPY.claudeCliNotFound)
    case 'claudeCommandExited':
      return typeof params?.code === 'string'
        ? t('hostCopy.claudeCommandExited', COPY.claudeCommandExited, { code: params.code })
        : null
    case 'claudeCommandExitedWithoutCode':
      return t('hostCopy.claudeCommandExitedWithoutCode', COPY.claudeCommandExitedWithoutCode)
    case 'claudeSignInDenied':
      return t('hostCopy.claudeSignInDenied', COPY.claudeSignInDenied)
    case 'claudeSignInTimedOut':
      return t('hostCopy.claudeSignInTimedOut', COPY.claudeSignInTimedOut)
    case 'claudePastedCodeRejected':
      return t('hostCopy.claudePastedCodeRejected', COPY.claudePastedCodeRejected)
    case 'claudeLoginWithoutEmail':
      return t('hostCopy.claudeLoginWithoutEmail', COPY.claudeLoginWithoutEmail)
    case 'claudeSignInFailed':
      return t('hostCopy.claudeSignInFailed', COPY.claudeSignInFailed)
    default:
      return null
  }
}
