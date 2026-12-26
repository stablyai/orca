import { describe, expect, it } from 'vitest'
import { sanitizeWarningModelLabel } from './worker-model-warning'

describe('worker model-not-found warnings', () => {
  it('sanitizes control characters, ANSI escapes, and long model names', () => {
    const label = sanitizeWarningModelLabel(
      `\x1b[31mgpt-6.3\nforged\r\x00${'a'.repeat(300)}\x1b[0m`
    )
    expect(label).not.toMatch(/\p{Cc}/u)
    expect(label?.startsWith('gpt-6.3 forged')).toBe(true)
    expect((label ?? '').length).toBeLessThanOrEqual(121)
  })
})
