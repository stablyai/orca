import { describe, expect, it } from 'vitest'
import { usageLimitOutcome } from './usage-limit-message'

describe('usageLimitOutcome', () => {
  it('reads a limit message and its reset, but not a report that mentions one', () => {
    expect(usageLimitOutcome('Claude AI usage limit reached|1767272400')).toMatchObject({
      kind: 'usage-limit',
      resetsAt: '2026-01-01T13:00:00.000Z'
    })
    expect(usageLimitOutcome("You've hit your limit · resets 3pm")).toMatchObject({
      resetsAt: null
    })
    expect(usageLimitOutcome('I added a pause for when you hit your usage limit.')).toBeNull()
  })
})
