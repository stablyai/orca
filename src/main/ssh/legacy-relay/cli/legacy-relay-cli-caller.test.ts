import { describe, expect, it } from 'vitest'
import { legacyRelayTerminalHandle } from './legacy-relay-cli-caller'

describe('legacy relay terminal identity', () => {
  it('prefers the canonical Kairo handle and falls back only when it is absent', () => {
    expect(
      legacyRelayTerminalHandle({
        KAIRO_TERMINAL_HANDLE: 'term_kairo',
        ORCA_TERMINAL_HANDLE: 'term_legacy'
      })
    ).toBe('term_kairo')
    expect(legacyRelayTerminalHandle({ ORCA_TERMINAL_HANDLE: 'term_legacy' })).toBe('term_legacy')
    expect(
      legacyRelayTerminalHandle({ KAIRO_TERMINAL_HANDLE: '', ORCA_TERMINAL_HANDLE: 'term_legacy' })
    ).toBeUndefined()
    expect(legacyRelayTerminalHandle({})).toBeUndefined()
  })
})
