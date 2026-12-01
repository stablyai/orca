import { describe, expect, it } from 'vitest'
import { isBotLinkHostRefused } from './bot-link-host-refusal'

describe('isBotLinkHostRefused', () => {
  it('waits on a relay-paired host whose direct sign-in failed', () => {
    expect(isBotLinkHostRefused({ state: 'auth-failed', pairingRejected: false }, true)).toBe(false)
  })

  it('settles a direct-only auth failure, or a rejected pairing on any path', () => {
    expect(isBotLinkHostRefused({ state: 'auth-failed', pairingRejected: false }, false)).toBe(true)
    expect(isBotLinkHostRefused({ state: 'reconnecting', pairingRejected: true }, true)).toBe(true)
    expect(isBotLinkHostRefused({ state: 'reconnecting', pairingRejected: false }, false)).toBe(
      false
    )
  })
})
