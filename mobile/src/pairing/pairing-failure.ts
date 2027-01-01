import type { Translate } from '../i18n/mobile-i18n'
import { expiredCodeMessage } from './expired-code-message'
import { PairingCodeRejectedError, PairingUnreachableError } from './pairing-candidate-race'
import { RuntimeAccessLinkError } from './mobile-pairing-offer-scope'
import { errorMessage } from '../../../src/shared/errors/error-message'

export type PairingFailure = {
  message: string
  /** Raw text for support, shown only behind Details. */
  details: string | null
  /** The same code can still work; without it only a new code helps. */
  canRetry: boolean
}

export function newCodeNeeded(message: string): PairingFailure {
  return { message, details: null, canRetry: false }
}

export function describePairingFailure(
  error: unknown,
  timedOut: boolean,
  t: Translate
): PairingFailure {
  if (timedOut || error instanceof PairingUnreachableError) {
    return {
      message: t(
        'app.pairing.noAnswer',
        'Your computer didn’t answer. Make sure it’s awake with Orca open, then try again.'
      ),
      details: null,
      canRetry: true
    }
  }
  // Desktops refuse an expired, rotated or already-used (single-use) code as unauthorized.
  if (error instanceof PairingCodeRejectedError) {
    return newCodeNeeded(expiredCodeMessage(t))
  }
  if (error instanceof RuntimeAccessLinkError) {
    return newCodeNeeded(
      t(
        'app.pairScan.runtimeAccessLink',
        'This link is for another Orca app. Scan the code in Settings → Mobile on your computer, or run orca pair --mobile on your server.'
      )
    )
  }
  return {
    message: t('common.loadError.generic', 'Something went wrong. Try again.'),
    details: errorMessage(error),
    canRetry: true
  }
}
