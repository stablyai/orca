import { describe, expect, it } from 'vitest'
import { isComposioPlanLimit, retryAfterMs } from './composio-api-errors'

describe('composio-api-errors', () => {
  it('treats whitespace-only Retry-After headers as absent rather than 0ms', () => {
    expect(retryAfterMs('   ', 1_000)).toBeNull()
    expect(retryAfterMs('\t\n', 1_000)).toBeNull()
    expect(retryAfterMs(' 2 ', 1_000)).toBe(2_000)
  })

  it('classifies non-429 burst rate limits as temporary rather than permanent plan limits', () => {
    expect(isComposioPlanLimit(400, 'rate_limit', 'Rate limit exceeded')).toBe(false)
    expect(isComposioPlanLimit(403, undefined, 'Rate limit exceeded, slow down')).toBe(false)
    expect(isComposioPlanLimit(429, undefined, 'Too many requests')).toBe(false)
    expect(isComposioPlanLimit(402, undefined, 'Payment required')).toBe(true)
    expect(isComposioPlanLimit(429, undefined, 'Monthly quota exceeded')).toBe(true)
    expect(isComposioPlanLimit(400, 'plan_limit', 'Plan limit reached')).toBe(true)
  })
})
