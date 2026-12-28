import { describe, expect, it } from 'vitest'

import { antigravityUnifiedProbeEnv } from './native-credential-slot'

describe('antigravityUnifiedProbeEnv', () => {
  it('injects 1 when the var is unset, matching Orca reading the unified slot', () => {
    expect(antigravityUnifiedProbeEnv({}, 'darwin')).toEqual({ AGY_UNIFIED_LOGIN: '1' })
  })

  it('injects 1 when the var is empty or whitespace', () => {
    expect(antigravityUnifiedProbeEnv({ AGY_UNIFIED_LOGIN: '' }, 'linux')).toEqual({
      AGY_UNIFIED_LOGIN: '1'
    })
    expect(antigravityUnifiedProbeEnv({ AGY_UNIFIED_LOGIN: '  ' }, 'darwin')).toEqual({
      AGY_UNIFIED_LOGIN: '1'
    })
  })

  it('keeps explicit values by omitting the key, since agy and Orca read them the same way', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      for (const raw of ['1', 'true', 'TRUE', 'on', '0', 'false', 'yes', 'off']) {
        expect(antigravityUnifiedProbeEnv({ AGY_UNIFIED_LOGIN: raw }, platform)).toEqual({})
      }
    }
  })

  it('keeps an explicit opt-out on every platform', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      for (const raw of ['0', 'false']) {
        expect(antigravityUnifiedProbeEnv({ AGY_UNIFIED_LOGIN: raw }, platform)).toEqual({})
      }
    }
  })
})
