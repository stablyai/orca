import { describe, expect, it } from 'vitest'
import { watchGatewayEnabled, watchLinkEnabled } from './watch-gateway-availability'

describe('watch gateway availability', () => {
  const linked = { start() {} }

  it('offers the prompt category only on iOS when the native module is in the binary', () => {
    expect(watchGatewayEnabled('ios', linked)).toBe(true)
    expect(watchGatewayEnabled('ios', null)).toBe(false)
    expect(watchGatewayEnabled('android', linked)).toBe(false)
    expect(watchGatewayEnabled('web', linked)).toBe(false)
  })

  it('opens host RPC for the watch link on iOS and Android, never on web or without the module', () => {
    expect(watchLinkEnabled('ios', linked)).toBe(true)
    expect(watchLinkEnabled('android', linked)).toBe(true)
    expect(watchLinkEnabled('android', null)).toBe(false)
    expect(watchLinkEnabled('web', linked)).toBe(false)
    expect(watchLinkEnabled('web', null)).toBe(false)
  })
})
