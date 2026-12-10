import { describe, expect, it } from 'vitest'
import { advertisesSessionSteering } from './acp-dialect'

describe('advertisesSessionSteering', () => {
  it('accepts only an advertised steering.supported flag', () => {
    expect(
      advertisesSessionSteering({ protocolVersion: 1, _meta: { steering: { supported: true } } })
    ).toBe(true)
    expect(
      advertisesSessionSteering({ protocolVersion: 1, _meta: { steering: { supported: false } } })
    ).toBe(false)
    expect(advertisesSessionSteering({ protocolVersion: 1 })).toBe(false)
    expect(advertisesSessionSteering({ protocolVersion: 1, _meta: {} })).toBe(false)
  })
})
