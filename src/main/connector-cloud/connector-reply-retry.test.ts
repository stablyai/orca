import { expect, it, vi } from 'vitest'
import { ConnectorReplyRetry } from './connector-reply-retry'

it('keeps a later group held until its own retry deadline', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    const retry = new ConnectorReplyRetry(() => {})
    retry.prepared(['a'], { ok: false, status: 503, error: 'unavailable', retryAfterMs: null })
    vi.advanceTimersByTime(5_000)
    retry.prepared(['b', 'c'], {
      ok: false,
      status: 429,
      error: 'rate_limited',
      retryAfterMs: 120_000
    })
    vi.advanceTimersByTime(25_000)
    expect(retry.holds('a')).toBe(false)
    expect(retry.holds('b')).toBe(true)
    expect(retry.holds('c')).toBe(true)
    vi.advanceTimersByTime(94_999)
    expect(retry.holds('b')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(retry.holds('b')).toBe(false)
    expect(retry.holds('c')).toBe(false)
    retry.retire()
  } finally {
    vi.useRealTimers()
  }
})
