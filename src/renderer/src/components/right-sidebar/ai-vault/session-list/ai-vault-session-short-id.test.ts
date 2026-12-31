import { describe, expect, it } from 'vitest'
import { shortSessionId } from './ai-vault-session-short-id'

describe('shortSessionId', () => {
  it('keeps the trailing eight characters of a UUIDv7 session id', () => {
    expect(shortSessionId('0193b0d4-7f2a-7c1e-9a3b-5c223e0a')).toBe('5c223e0a')
  })

  it('keeps ids shorter than eight characters unchanged', () => {
    expect(shortSessionId('abc123')).toBe('abc123')
  })

  it('distinguishes nearby UUIDv7 sessions that share a timestamp prefix', () => {
    expect(shortSessionId('0193b0d4-7f2a-7c1e-9a3b-5c223e0a')).not.toBe(
      shortSessionId('0193b0d4-7f2a-7c1e-9a3b-7d1f9c42')
    )
  })
})
