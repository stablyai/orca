import { describe, expect, it } from 'vitest'
import { watchGatewayEnabled, watchHostConnection } from './watch-gateway-availability'

describe('watch gateway availability', () => {
  it('opens host RPC only on iOS when the native module is in the binary', () => {
    const linked = { start() {} }
    expect(watchGatewayEnabled('ios', linked)).toBe(true)
    expect(watchGatewayEnabled('ios', null)).toBe(false)
    expect(watchGatewayEnabled('android', linked)).toBe(false)
    expect(watchGatewayEnabled('web', null)).toBe(false)
    expect(watchGatewayEnabled('web', linked)).toBe(false)
  })

  it('reports offline when pairing is rejected or relay reports unreachable/offline', () => {
    expect(watchHostConnection({ state: 'connected' })).toBe('connected')
    expect(watchHostConnection({ state: 'connecting' })).toBe('connecting')
    expect(
      watchHostConnection({ state: 'reconnecting', relayHostReachability: 'connecting' })
    ).toBe('connecting')
    expect(watchHostConnection({ state: 'disconnected' })).toBe('offline')
    expect(watchHostConnection({ state: 'auth-failed' })).toBe('offline')
    expect(watchHostConnection({ state: 'reconnecting', pairingRejected: true })).toBe('offline')
    expect(
      watchHostConnection({ state: 'reconnecting', relayHostReachability: 'unreachable' })
    ).toBe('offline')
    expect(
      watchHostConnection({ state: 'reconnecting', relayHostReachability: 'host-offline' })
    ).toBe('offline')
    expect(
      watchHostConnection({ state: 'reconnecting', relayHostReachability: 'credential-refused' })
    ).toBe('offline')
    expect(
      watchHostConnection({ state: 'reconnecting', relayHostReachability: 'signed-out' })
    ).toBe('offline')
  })
})
