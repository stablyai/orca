import { describe, expect, it } from 'vitest'
import {
  decideWebPairingStartup,
  parseWebPairingInput,
  readPairingInputFromLocation,
  type WebPairingOffer
} from './web-pairing'
import {
  createStoredWebRuntimeEnvironment,
  isStoredPairingDamaged
} from './web-runtime-environment'
import { PAIRING_INPUT_MAX_CHARACTERS } from '../../../../shared/remote-runtime/pairing/mobile-pairing-protocol-limits'

describe('web pairing input', () => {
  const offer: WebPairingOffer = {
    v: 2,
    endpoint: 'ws://127.0.0.1:6768',
    deviceToken: 'token',
    publicKeyB64: 'irIcisaEV5RhVDZymHOYuDVeP7SOWqmHPHbzk8XU1h4='
  }

  function encodeOffer(overrides: Record<string, unknown> = {}) {
    return Buffer.from(JSON.stringify({ ...offer, ...overrides }), 'utf-8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  }

  it('rejects oversized raw codes, URLs, and location queries before parsing', () => {
    const code = encodeOffer()
    const oversizedRawCode = `${code}${' '.repeat(PAIRING_INPUT_MAX_CHARACTERS)}`
    const oversizedQuery = `?pairing=${code}&ignored=${'A'.repeat(PAIRING_INPUT_MAX_CHARACTERS)}`
    const location = { search: oversizedQuery, hash: '' }

    expect(parseWebPairingInput(oversizedRawCode)).toBeNull()
    expect(
      parseWebPairingInput(`orca://pair${oversizedQuery.replace('pairing=', 'code=')}`)
    ).toBeNull()
    expect(readPairingInputFromLocation(location)).toBeNull()
  })

  it('rejects orca URLs outside the exact pairing route', () => {
    expect(parseWebPairingInput(`orca://pairing?code=${encodeOffer()}`)).toBeNull()
    expect(parseWebPairingInput(`orca://pair-extra?code=${encodeOffer()}`)).toBeNull()
  })

  it.each([
    ['truncated', 'irIcisaEV5RhVDZymHOYuDVeP7SOWqmHPHbzk8XU1'],
    ['short', 'irIcisaEV5RhVDZymHOYuA=='],
    ['non-base64', 'irIcisaEV5RhVDZymHOYuDVeP7SOWqmHPHbzk8XU1h*=']
  ])('refuses a %s host key in a new or saved pairing', (_label, publicKeyB64) => {
    const save = (key: string) =>
      createStoredWebRuntimeEnvironment({ name: 'Home', offer: { ...offer, publicKeyB64: key } })

    expect(parseWebPairingInput(encodeOffer({ publicKeyB64 }))).toBeNull()
    expect(isStoredPairingDamaged(save(publicKeyB64))).toBe(true)
    expect(parseWebPairingInput(encodeOffer())).toEqual(offer)
    const link = encodeOffer({ publicKeyB64, scope: 'runtime' })
    expect(decideWebPairingStartup({ initialPairingInput: link, storedEnvironment: null })).toEqual(
      { kind: 'show-connect', initialPairingInput: link }
    )
    expect(
      decideWebPairingStartup({
        initialPairingInput: link,
        storedEnvironment: save(offer.publicKeyB64)
      })
    ).toEqual({ kind: 'confirm-replace-saved-server', initialPairingInput: link })
    expect(isStoredPairingDamaged(save(offer.publicKeyB64))).toBe(false)
  })

  it('auto-saves a runtime link only when it targets the saved server', () => {
    const storedEnvironment = {
      id: 'web-1',
      name: 'Home',
      endpoints: [{ endpoint: offer.endpoint, publicKeyB64: offer.publicKeyB64 }]
    }
    const samePairing = encodeOffer({ scope: 'runtime', deviceToken: 'fresh-token' })
    const otherPairing = encodeOffer({ scope: 'runtime', endpoint: 'wss://attacker.example' })

    expect(
      decideWebPairingStartup({ initialPairingInput: samePairing, storedEnvironment })
    ).toMatchObject({ kind: 'auto-save-runtime-offer' })
    expect(
      decideWebPairingStartup({ initialPairingInput: otherPairing, storedEnvironment })
    ).toEqual({ kind: 'confirm-replace-saved-server', initialPairingInput: otherPairing })
    expect(
      decideWebPairingStartup({ initialPairingInput: otherPairing, storedEnvironment: null })
    ).toMatchObject({ kind: 'auto-save-runtime-offer' })
  })
})
