import { expect, it } from 'vitest'
import { usageLimitTransitionDeadlines } from './use-native-chat-usage-limit-transitions'

const RESET = Date.UTC(2026, 11, 1, 2, 0)
const cut = { turnItemId: 'limited-turn', resetsAt: RESET }

it("holds sends until the host's later same-account time while Continue keeps the reset", () => {
  const later = RESET + 30 * 60_000
  expect(usageLimitTransitionDeadlines(cut, RESET, later)).toEqual({
    manualAt: RESET,
    holdAt: later
  })
  // After a switch frees the chat early, both move earlier together.
  const early = RESET - 60 * 60_000
  expect(usageLimitTransitionDeadlines(cut, early, early)).toEqual({
    manualAt: early,
    holdAt: early
  })
})

it('names no deadline for an unknown reset or no cut, so nothing is held', () => {
  expect(usageLimitTransitionDeadlines({ turnItemId: 't' }, undefined, undefined)).toEqual({
    manualAt: undefined,
    holdAt: undefined
  })
  expect(usageLimitTransitionDeadlines(null, RESET, RESET)).toEqual({
    manualAt: undefined,
    holdAt: undefined
  })
})
