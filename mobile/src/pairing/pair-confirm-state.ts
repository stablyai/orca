import type { Translate } from '../i18n/mobile-i18n'
import { isExpiredPairingCode, parsePastedPairingCode } from './pairing'
import { expiredCodeMessage } from './expired-code-message'
import type { PairingOffer } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'

export type PairConfirmRouteState =
  | { kind: 'ready'; offer: PairingOffer; errorMessage: '' }
  | { kind: 'error'; offer: null; errorMessage: string }

export function resolvePairConfirmRouteState(
  code: string | string[] | undefined,
  t: Translate
): PairConfirmRouteState {
  if (!code) {
    return {
      kind: 'error',
      offer: null,
      errorMessage: t('connection.pairConfirmState.missingCode', 'Missing pairing code')
    }
  }

  const offer = typeof code === 'string' ? parsePastedPairingCode(code) : null
  if (!offer) {
    return {
      kind: 'error',
      offer: null,
      errorMessage:
        typeof code === 'string' && isExpiredPairingCode(code)
          ? expiredCodeMessage(t)
          : t('connection.pairConfirmState.invalidCode', 'Not a valid pairing code')
    }
  }

  return { kind: 'ready', offer, errorMessage: '' }
}
