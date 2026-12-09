import { describe, expect, it } from 'vitest'
import { GoogleToolError } from './google-api-client'
import { parseDraftRef } from './google-gmail-write'

describe('parseDraftRef echoes invalid refs without splitting emoji', () => {
  it('keeps the rejection message well-formed when an emoji straddles the 80-unit cap', () => {
    const ref = 'a'.repeat(79) + '😀tail'
    expect(() => parseDraftRef(ref)).toThrow(GoogleToolError)
    try {
      parseDraftRef(ref)
    } catch (error) {
      expect((error as Error).message.isWellFormed()).toBe(true)
    }
  })

  it('accepts a bare draft id', () => {
    expect(parseDraftRef('abc123')).toBe('abc123')
  })
})
