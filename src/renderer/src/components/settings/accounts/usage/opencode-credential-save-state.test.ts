import { describe, expect, it } from 'vitest'
import {
  getCredentialSaveRefusal,
  getOpenCodeCredentialBadge
} from './opencode-credential-save-state'

describe('getOpenCodeCredentialBadge', () => {
  it('shows actual protection for a configured key instead of a generic saved state', () => {
    expect(getOpenCodeCredentialBadge(true, 'sealed')).toBe('saved-sealed')
    expect(getOpenCodeCredentialBadge(true, 'plaintext')).toBe('saved-plaintext')
    expect(getOpenCodeCredentialBadge(true, null)).toBe('saved-sealed')
  })

  it('keeps checking, unavailable, and not-saved states distinct', () => {
    expect(getOpenCodeCredentialBadge('loading', null)).toBe('checking')
    expect(getOpenCodeCredentialBadge('unavailable', null)).toBe('unavailable')
    expect(getOpenCodeCredentialBadge(false, null)).toBe('not-saved')
  })
})

describe('getCredentialSaveRefusal', () => {
  it('surfaces the OS-backed refusal cause and ignores unrelated failures', () => {
    const refusal = new Error(
      'Cannot save credential: OS-backed protection is required but unavailable (no OS keyring). Your existing credential was left unchanged.'
    )
    expect(getCredentialSaveRefusal(refusal)).toBe(refusal.message)
    expect(getCredentialSaveRefusal(new Error('network down'))).toBeNull()
    expect(
      getCredentialSaveRefusal('Cannot save credential: OS-backed protection is required')
    ).toBeNull()
    expect(getCredentialSaveRefusal(undefined)).toBeNull()
  })
})
