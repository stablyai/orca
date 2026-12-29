import { describe, expect, it } from 'vitest'
import { getProviderFlags } from './automation-handler-flags'

describe('getProviderFlags', () => {
  it('accepts repeated and comma-separated providers', () => {
    expect(getProviderFlags(new Map([['provider', 'codex\u0000muse']]))).toEqual(['codex', 'muse'])
    expect(getProviderFlags(new Map([['provider', 'codex,muse']]))).toEqual(['codex', 'muse'])
  })

  it('rejects unknown and duplicate providers', () => {
    expect(() => getProviderFlags(new Map([['provider', 'codex\u0000codex']]))).toThrow(
      'unique'
    )
    expect(() => getProviderFlags(new Map([['provider', 'unknown']]))).toThrow('Unknown provider')
  })
})
