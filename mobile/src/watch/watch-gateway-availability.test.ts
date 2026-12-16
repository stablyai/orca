import { describe, expect, it } from 'vitest'
import {
  initialWatchPresence,
  watchGatewayEnabled,
  watchLinkEnabled
} from './watch-gateway-availability'

describe('watch gateway availability', () => {
  const linked = { start() {} }
  const reporting = { start() {}, watchAvailable: () => true }

  it('offers the prompt category only on iOS when the native module is in the binary', () => {
    expect(watchGatewayEnabled('ios', linked)).toBe(true)
    expect(watchGatewayEnabled('ios', null)).toBe(false)
    expect(watchGatewayEnabled('android', linked)).toBe(false)
    expect(watchGatewayEnabled('web', linked)).toBe(false)
  })

  it('opens host RPC for the watch link on iOS and Android only while a watch is present', () => {
    expect(watchLinkEnabled('ios', linked, true)).toBe(true)
    expect(watchLinkEnabled('android', reporting, true)).toBe(true)
    expect(watchLinkEnabled('android', reporting, false)).toBe(false)
    expect(watchLinkEnabled('android', null, true)).toBe(false)
    expect(watchLinkEnabled('web', linked, true)).toBe(false)
    expect(watchLinkEnabled('web', null, true)).toBe(false)
  })

  it('keeps host RPC closed on an Android binary that still links the old no-op module', () => {
    expect(watchLinkEnabled('android', linked, true)).toBe(false)
    expect(watchLinkEnabled('ios', linked, true)).toBe(true)
  })

  it('takes the presence a module reports, and stays on for one that reports none', () => {
    expect(initialWatchPresence({ watchAvailable: () => false })).toBe(false)
    expect(initialWatchPresence({ watchAvailable: () => true })).toBe(true)
    expect(initialWatchPresence({})).toBe(true)
    expect(initialWatchPresence(null)).toBe(true)
  })
})
