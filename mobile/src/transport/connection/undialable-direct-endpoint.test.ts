// #53751: a relay-paired host whose offer carried only a loopback or link-local direct endpoint
// never redials it; a host without Relay keeps dialing its only route.
import { describe, expect, it } from 'vitest'
import type { MobileRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { skipsDirectEndpoint } from './undialable-direct-endpoint'

const relay: MobileRelayEndpoint = {
  v: 1,
  directorUrl: 'https://director.example.com',
  cellUrl: 'https://cell.example.com',
  assignmentEpoch: 1,
  relayHostId: 'relayHostId00001',
  e2eeFraming: 2
}

describe('skipsDirectEndpoint', () => {
  it('skips loopback and link-local endpoints of a relay-paired host', () => {
    for (const endpoint of [
      'ws://127.0.0.1:6800',
      'ws://[::1]:6768',
      'ws://localhost:6768',
      'ws://169.254.10.20:6768',
      'ws://[fe80::1]:6768'
    ]) {
      expect(skipsDirectEndpoint({ endpoint, relay })).toBe(true)
    }
  })

  it('dials a reachable LAN address, and any address of a host without Relay', () => {
    expect(skipsDirectEndpoint({ endpoint: 'ws://192.168.1.20:6768', relay })).toBe(false)
    expect(skipsDirectEndpoint({ endpoint: 'ws://127.0.0.1:6800' })).toBe(false)
  })
})
