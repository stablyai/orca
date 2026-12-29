import { describe, expect, it } from 'vitest'
import {
  parseWebPairingInput,
  readPairingInputFromLocation,
  readPairingLinkProblem,
  type WebPairingOffer
} from './web-pairing'
import { PAIRING_INPUT_MAX_CHARACTERS } from '../../../../shared/remote-runtime/pairing/mobile-pairing-protocol-limits'

describe('web pairing input', () => {
  const offer: WebPairingOffer = {
    v: 2,
    endpoint: 'ws://127.0.0.1:6768',
    deviceToken: 'token',
    publicKeyB64: 'public-key'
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

  it('reports a cut pairing link, but not a readable one or an unrelated fragment', () => {
    const cut = encodeOffer().slice(0, 40)

    expect(readPairingLinkProblem({ search: '', hash: `#pairing=${cut}` })).toBe('incomplete-code')
    expect(readPairingLinkProblem({ search: `?pairing=${cut}`, hash: '' })).toBe('incomplete-code')
    expect(readPairingLinkProblem({ search: '', hash: `#pairing=${encodeOffer()}` })).toBeNull()
    expect(readPairingLinkProblem({ search: '', hash: '#foo' })).toBeNull()
  })
})
