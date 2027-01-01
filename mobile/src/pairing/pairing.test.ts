import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_INVITE_TTL_MS,
  PairingOfferSchema,
  type PairingOffer
} from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { cleanPastedPairingCode } from '#shared/remote-runtime/pairing/pasted-pairing-code'
import type { Translate } from '../i18n/mobile-i18n'
import { pairingRelay } from '../test-support/pairing-relay-fixture'
import { resolvePairConfirmRouteState } from './pair-confirm-state'
import {
  decodePairingUrl,
  extractPairingCodeFromUrl,
  isExpiredPairingCode,
  parsePastedPairingCode
} from './pairing'

const PHONE_NOW = 1_700_000_000_000
const translate: Translate = (_key, fallback) => fallback

function relayOffer(inviteExpiresAt: number): PairingOffer {
  return {
    v: 2,
    endpoint: 'ws://192.168.1.20:6768',
    deviceToken: 'device-token',
    publicKeyB64: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
    relay: { ...pairingRelay(), inviteExpiresAt }
  }
}

describe('mobile pairing code parsing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(PHONE_NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('accepts lagging-clock Relay offers while keeping expiry and desktop TTL strict', () => {
    const serverNow = PHONE_NOW + 5 * 60 * 1000
    const laggedOffer = relayOffer(serverNow + MAX_INVITE_TTL_MS)
    const laggedUrl = encodePairingOffer(laggedOffer, () => serverNow)

    expect(decodePairingUrl(laggedUrl)).toEqual(laggedOffer)
    expect(parsePastedPairingCode(laggedUrl)).toEqual(laggedOffer)
    expect(PairingOfferSchema.safeParse(laggedOffer).success).toBe(false)

    const expiredOffer = relayOffer(PHONE_NOW)
    const expiredUrl = encodePairingOffer(expiredOffer, () => PHONE_NOW - 1_000)

    expect(decodePairingUrl(expiredUrl)).toBeNull()
    expect(parsePastedPairingCode(expiredUrl)).toBeNull()
    expect(isExpiredPairingCode(expiredUrl)).toBe(true)
  })

  it('resolves wrapped, quoted, multiline pasted URLs in extraction and pair-confirm', () => {
    const offer = relayOffer(PHONE_NOW + 5 * 60 * 1000)
    const url = encodePairingOffer(offer, () => PHONE_NOW)
    const wrapped = `"<${url.replace(/.{40}/g, '$&\n  ')}>"`

    const cleaned = cleanPastedPairingCode(wrapped)
    expect(extractPairingCodeFromUrl(cleaned)).toBe(url.slice('orca://pair?code='.length))
    expect(resolvePairConfirmRouteState(wrapped, translate)).toEqual({
      kind: 'ready',
      offer,
      errorMessage: ''
    })
  })
})
