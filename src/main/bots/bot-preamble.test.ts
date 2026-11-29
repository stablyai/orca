import { describe, expect, it } from 'vitest'
import { botRulesSections } from './bot-preamble'

const PROMISE_RULE =
  "- Don't promise a later update unless something will wake you to deliver it (a worker that reports here, or a wait); otherwise finish now or say what's blocking."

describe('bot rules', () => {
  it('puts the promised-work rule right after the wait rule', () => {
    const lines = botRulesSections('claude').rules.split('\n')
    const at = lines.indexOf(PROMISE_RULE)
    expect(at).toBeGreaterThan(0)
    expect(lines[at - 1]).toMatch(/^- "Tell me when X" .* is a wait:/)
  })
})
