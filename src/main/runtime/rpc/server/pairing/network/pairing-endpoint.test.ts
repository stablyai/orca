import { describe, expect, it } from 'vitest'
import { resolveAdvertisedPairingEndpoint } from './pairing-endpoint'

describe('resolveAdvertisedPairingEndpoint without override', () => {
  it('preserves a pinned non-wildcard listener host', () => {
    expect(resolveAdvertisedPairingEndpoint('ws://100.64.1.20:6768', null)).toEqual({
      ok: true,
      endpoint: 'ws://100.64.1.20:6768'
    })
  })

  it('rejects bare port-zero spellings', () => {
    for (const address of ['192.168.1.20:0', '192.168.1.20:00', '[::1]:0', '[::1]:000']) {
      expect(resolveAdvertisedPairingEndpoint('ws://127.0.0.1:6768', address)).toEqual({
        ok: false,
        reason: 'invalid_advertised_endpoint',
        guidance: expect.any(String)
      })
    }
  })

  it('keeps a valid bare port', () => {
    expect(resolveAdvertisedPairingEndpoint('ws://127.0.0.1:6768', '192.168.1.20:6769')).toEqual({
      ok: true,
      endpoint: 'ws://192.168.1.20:6769'
    })
  })

  it('falls back to 127.0.0.1 for wildcard listeners', () => {
    for (const boundEndpoint of ['ws://0.0.0.0:6768', 'ws://[::]:6768']) {
      expect(resolveAdvertisedPairingEndpoint(boundEndpoint, null)).toEqual({
        ok: true,
        endpoint: 'ws://127.0.0.1:6768'
      })
    }
  })
})
