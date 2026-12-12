import { describe, expect, it } from 'vitest'
import { resolveAdvertisedPairingEndpoint } from './pairing-endpoint'

describe('resolveAdvertisedPairingEndpoint without override', () => {
  it('preserves a pinned non-wildcard listener host', () => {
    expect(resolveAdvertisedPairingEndpoint('ws://100.64.1.20:6768', null)).toEqual({
      ok: true,
      endpoint: 'ws://100.64.1.20:6768'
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
