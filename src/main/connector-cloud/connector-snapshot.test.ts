import { describe, expect, it } from 'vitest'
import { ANSWER_CUT_NOTE, capAnswer } from './connector-snapshot'

describe('capAnswer', () => {
  it('closes an open Markdown code fence when truncating CRLF replies', () => {
    const text = [
      'Intro line',
      '```ts',
      'const alpha = 1000',
      'const beta = 2000',
      'const gamma = 3000',
      'const delta = 4000',
      '```'
    ].join('\r\n')
    const capped = capAnswer(text, 95)

    expect(capped).toContain('```ts\r\n')
    expect(capped.endsWith(`\n\`\`\`\n\n${ANSWER_CUT_NOTE}`)).toBe(true)
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(95)
  })

  it('does not add an extra closing fence when a CRLF code block already closed before the cut', () => {
    const text = [
      '```ts',
      'const a = 1',
      '```',
      'Trailing paragraph that is definitely long enough to exceed the byte budget and get truncated cleanly here.'
    ].join('\r\n')
    const capped = capAnswer(text, 105)

    expect(capped).toContain('```\r\nTrailing')
    expect(capped.endsWith(`\n\`\`\`\n\n${ANSWER_CUT_NOTE}`)).toBe(false)
    expect(capped.endsWith(`\n\n${ANSWER_CUT_NOTE}`)).toBe(true)
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(105)
  })
})
