import { describe, expect, it } from 'vitest'
import { elapsedBucketMs, formatElapsed, withElapsed } from './live-alert-elapsed'

describe('formatElapsed', () => {
  it('shows nothing for the first minute', () => {
    expect(formatElapsed(0)).toBe('')
    expect(formatElapsed(59_999)).toBe('')
  })

  it('counts minutes, then hours and minutes', () => {
    expect(formatElapsed(60_000)).toBe('1 min')
    expect(formatElapsed(12 * 60_000 + 40_000)).toBe('12 min')
    expect(formatElapsed(60 * 60_000)).toBe('1 h')
    expect(formatElapsed(65 * 60_000)).toBe('1 h 5 min')
  })

  it('never changes within a minute, so a tick does not repost the card', () => {
    const a = formatElapsed(3 * 60_000 + 1_000)
    const b = formatElapsed(3 * 60_000 + 59_000)
    expect(a).toBe(b)
    expect(elapsedBucketMs(3 * 60_000 + 1_000)).toBe(elapsedBucketMs(3 * 60_000 + 59_000))
  })
})

describe('withElapsed', () => {
  it('appends the elapsed text once there is any', () => {
    expect(withElapsed('Running npm test', 0)).toBe('Running npm test')
    expect(withElapsed('Running npm test', 4 * 60_000)).toBe('Running npm test · 4 min')
  })
})
