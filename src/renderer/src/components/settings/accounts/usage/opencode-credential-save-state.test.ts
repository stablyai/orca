import { describe, expect, it } from 'vitest'
import {
  getCredentialSaveRefusal,
  getOpenCodeCredentialBadge
} from './opencode-credential-save-state'

describe('getOpenCodeCredentialBadge', () => {
  it('shows the OS-keychain label only for explicit trusted OS-sealed status', () => {
    expect(getOpenCodeCredentialBadge(true, 'sealed', true)).toBe('saved-sealed')
    expect(getOpenCodeCredentialBadge(true, 'plaintext', false)).toBe('saved-plaintext')
  })

  it('labels generic ciphertext, unknown protection, and legacy basic_text as not OS-sealed', () => {
    expect(getOpenCodeCredentialBadge(true, 'sealed', false)).toBe('saved-not-os-sealed')
    expect(getOpenCodeCredentialBadge(true, null, false)).toBe('saved-not-os-sealed')
    expect(getOpenCodeCredentialBadge(true, null, true)).toBe('saved-not-os-sealed')
  })

  it('keeps checking, unavailable, and not-saved states distinct', () => {
    expect(getOpenCodeCredentialBadge('loading', null, false)).toBe('checking')
    expect(getOpenCodeCredentialBadge('unavailable', null, false)).toBe('unavailable')
    expect(getOpenCodeCredentialBadge(false, null, false)).toBe('not-saved')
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

  it('surfaces the cause from IPC-wrapped refusals with wrapping stripped', () => {
    const wrapped = new Error(
      "Error invoking remote method 'opencodeGoCredentials:saveApiKey': Error: Cannot save credential: OS-backed protection is required but unavailable (no OS keyring)."
    )
    expect(getCredentialSaveRefusal(wrapped)).toBe(
      'Cannot save credential: OS-backed protection is required but unavailable (no OS keyring).'
    )
  })
})
