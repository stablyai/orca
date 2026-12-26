import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { isHeldByOneClient } from './device-entry'
import { DeviceRegistry } from './device-registry'
import { devicePrincipalOf, fingerprintAuthenticatedPairingCredential } from './device-principal'
import { hashPairingToken } from './device-token-hash'
import { PairingTicketExchangeError } from './pairing-ticket-exchange'
import './mobile-pairing-files'

const REPLACEMENT = 'a'.repeat(48)
const RETRY = 'b'.repeat(48)
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-ticket-exchange-'))
})

afterEach(() => {
  removeTreeSync(dir)
})

function pairedOffer(registry: DeviceRegistry) {
  const offer = registry.getOrCreatePendingDevice('Phone', 'mobile')
  registry.updateLastSeen(offer.deviceId)
  return offer
}

function expectExchangeError(run: () => void, code: PairingTicketExchangeError['code']): void {
  let thrown: unknown = null
  try {
    run()
  } catch (error) {
    thrown = error
  }
  expect(thrown instanceof PairingTicketExchangeError ? thrown.code : thrown).toBe(code)
}

describe('pairing ticket exchange', () => {
  it('keeps the pairing token until the replacement is first used, then retires it', () => {
    const registry = new DeviceRegistry(dir)
    const offer = pairedOffer(registry)
    registry.exchangePairingTicket(offer.deviceId, offer.token, REPLACEMENT)
    // Lost reply: the client still has only the pairing token, which still works.
    expect(registry.validateToken(offer.token)?.deviceId).toBe(offer.deviceId)

    const signedIn = registry.validateToken(REPLACEMENT)
    expect(signedIn).toMatchObject({
      deviceId: offer.deviceId,
      tokenHash: hashPairingToken(REPLACEMENT)
    })
    expect(signedIn?.token).toBeUndefined()
    expect(signedIn?.ticket).toBeUndefined()
    expect(signedIn?.exchangeToken).toBeUndefined()
    expect(signedIn?.exchangeTokenHash).toBeUndefined()
    expect(registry.validateToken(offer.token)).toBeNull()

    // Same pairing for orchestration ownership; sockets still on the pairing token are cut.
    const principal = devicePrincipalOf(signedIn!)
    expect(principal.callerFingerprint).toBe(fingerprintAuthenticatedPairingCredential(offer.token))
    expect(principal.credentialRevision).toBe(1)
    expect(
      registry.resolveAuthenticatedPrincipal({
        deviceId: offer.deviceId,
        credentialRevision: 0,
        deviceToken: offer.token
      })
    ).toBeNull()

    const reloaded = new DeviceRegistry(dir)
    expect(reloaded.validateToken(REPLACEMENT)?.deviceId).toBe(offer.deviceId)
    expect(reloaded.validateToken(offer.token)).toBeNull()
  })

  it('treats a pairing code as shared until its exchanged token signs in', () => {
    const registry = new DeviceRegistry(dir)
    const offer = pairedOffer(registry)
    registry.exchangePairingTicket(offer.deviceId, offer.token, REPLACEMENT)
    const onCode = registry.validateToken(offer.token)
    expect(onCode && isHeldByOneClient(onCode)).toBe(false)

    const exchanged = registry.validateToken(REPLACEMENT)
    expect(exchanged && isHeldByOneClient(exchanged)).toBe(true)
  })

  it('persists the proposal before replying; a resend is idempotent and a second client cannot take over', () => {
    const registry = new DeviceRegistry(dir)
    const offer = pairedOffer(registry)
    registry.exchangePairingTicket(offer.deviceId, offer.token, REPLACEMENT)
    registry.exchangePairingTicket(offer.deviceId, offer.token, REPLACEMENT)
    // Another client holding the same code keeps using it; the first proposal is never displaced.
    expectExchangeError(
      () => registry.exchangePairingTicket(offer.deviceId, offer.token, RETRY),
      'ticket_exchange_pending'
    )

    const reloaded = new DeviceRegistry(dir)
    expect(reloaded.validateToken(offer.token)?.deviceId).toBe(offer.deviceId)
    expect(reloaded.validateToken(RETRY)).toBeNull()
    expect(reloaded.validateToken(REPLACEMENT)?.tokenHash).toBe(hashPairingToken(REPLACEMENT))
    expect(reloaded.validateToken(offer.token)).toBeNull()
  })

  it('keeps both tokens working when retiring the pairing token cannot be saved', () => {
    const registry = new DeviceRegistry(dir)
    const offer = pairedOffer(registry)
    registry.exchangePairingTicket(offer.deviceId, offer.token, REPLACEMENT)
    const save = registry['store'].save.bind(registry['store'])
    registry['store'].save = vi.fn(() => {
      throw new Error('disk full')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const signedIn = registry.validateToken(REPLACEMENT)
    expect(signedIn).toMatchObject({
      deviceId: offer.deviceId,
      tokenHash: hashPairingToken(REPLACEMENT)
    })
    // The replacement socket stays authenticated on later requests.
    expect(
      registry.resolveAuthenticatedPrincipal({
        deviceId: offer.deviceId,
        credentialRevision: devicePrincipalOf(signedIn!).credentialRevision,
        deviceToken: REPLACEMENT
      })
    ).not.toBeNull()
    expect(registry.validateToken(offer.token)?.deviceId).toBe(offer.deviceId)

    registry['store'].save = save
    registry.validateToken(REPLACEMENT)
    expect(registry.validateToken(offer.token)).toBeNull()
  })
})
