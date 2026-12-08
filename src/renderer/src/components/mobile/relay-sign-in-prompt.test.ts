import { describe, expect, it } from 'vitest'
import { relaySignInPrompt } from './relay-sign-in-prompt'

describe('relaySignInPrompt', () => {
  it('says a session expired only when one existed, and asks to sign in otherwise', () => {
    expect(relaySignInPrompt('reconnect-required', 'relay_network')).toBe('expired')
    expect(relaySignInPrompt('reconnect-required', 'relay_signed_out')).toBe('expired')
    expect(relaySignInPrompt('connected', 'relay_signed_out')).toBe('expired')
    for (const neverSignedIn of ['local', 'unconfigured', undefined] as const) {
      expect(relaySignInPrompt(neverSignedIn, 'relay_signed_out')).toBe('sign-in')
    }
    expect(relaySignInPrompt('local', 'relay_network')).toBeNull()
    expect(relaySignInPrompt('connected', 'relay_rate_limited')).toBeNull()
  })
})
