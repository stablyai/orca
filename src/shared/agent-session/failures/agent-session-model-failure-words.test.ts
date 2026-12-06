import { expect, it } from 'vitest'
import { agentSessionFailureFact } from './agent-session-failure'
import { agentSessionFailureSentence } from './agent-session-failure-words'
import { formatUsageLimitResetClock } from './agent-session-usage-limit'
import { structuredAgentSessionRejectionParts } from './structured-agent-session-rejection-words'

const RESETS_AT = Date.UTC(2026, 11, 8, 6, 43)
/** A time as the sentence keeps it on one line. */
const unbroken = (words: string) => words.replace(/(\d) (?=\p{L})/gu, '$1\u00a0')
const paused = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
  selection: { which: 'model', model: 'Gemini 4 Neon (High)', resetsAt: RESETS_AT }
})

// Worded from the fact by each reader, never by matching the writer's clock-dependent text.
it('words a pause’s reset in each reader’s own clock and day', () => {
  const zone = (timeZone: string) => (at: number) =>
    new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(at)
  const tokyo = agentSessionFailureSentence(paused, 'rejection', {
    usageLimitReset: zone('Asia/Tokyo')
  })
  const pacific = agentSessionFailureSentence(paused, 'rejection', {
    usageLimitReset: zone('America/Los_Angeles')
  })
  expect(tokyo).toContain(unbroken(zone('Asia/Tokyo')(RESETS_AT)))
  expect(pacific).toContain(unbroken(zone('America/Los_Angeles')(RESETS_AT)))
  expect(tokyo).not.toBe(pacific)
  // The same reader after the day boundary: the clock now names the day, as the reset is no longer today.
  const sameDay = (at: number) => formatUsageLimitResetClock(at, RESETS_AT - 60_000, 'en-US')
  const dayBefore = (at: number) =>
    formatUsageLimitResetClock(at, RESETS_AT - 2 * 86_400_000, 'en-US')
  expect(agentSessionFailureSentence(paused, 'rejection', { usageLimitReset: sameDay })).not.toBe(
    agentSessionFailureSentence(paused, 'rejection', { usageLimitReset: dayBefore })
  )
})

it('makes no claim about a reset the agent did not give', () => {
  const fact = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    selection: { which: 'model', model: 'Gemini 4 Neon (High)' }
  })
  expect(agentSessionFailureSentence(fact, 'rejection', {})).not.toMatch(/until|reset/i)
})

it('names the reset an effort refusal gave, in the reader’s clock', () => {
  const effort = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    selection: { which: 'effort', model: 'Gemini 4 Neon', effort: 'High', resetsAt: RESETS_AT }
  })
  const reader = (at: number) => `at reader time ${at}`
  expect(agentSessionFailureSentence(effort, 'rejection', { usageLimitReset: reader })).toBe(
    `High effort for Gemini 4 Neon is unavailable until at reader time ${RESETS_AT}.`
  )
})

// Every surface without a picker button (the phone, a chat with no picker) says how a paused send sends.
it('a paused send’s words end with its way out', () => {
  const effort = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    selection: { which: 'effort', model: 'Gemini 4 Neon', effort: 'High' }
  })
  expect(structuredAgentSessionRejectionParts(null, 'send', paused).at(-1)).toBe('pickModelToSend')
  expect(structuredAgentSessionRejectionParts(null, 'send', effort).at(-1)).toBe('pickEffortToSend')
  expect(
    structuredAgentSessionRejectionParts(null, 'send', agentSessionFailureFact('modelUnavailable'))
  ).not.toContain('pickModelToSend')
})

it('keeps a reset time on one line, and names an effort’s model without its tier', () => {
  const effort = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    selection: {
      which: 'effort',
      model: 'Gemini 4 Neon (High)',
      effort: 'High',
      resetsAt: RESETS_AT
    }
  })
  expect(
    agentSessionFailureSentence(effort, 'rejection', {
      usageLimitReset: () => 'Mon, Dec 7, 10:43 PM'
    })
  ).toBe('High effort for Gemini 4 Neon is unavailable until Mon, Dec 7, 10:43 PM.')
  // A model pause keeps the listed name whole.
  expect(
    agentSessionFailureSentence(paused, 'rejection', { usageLimitReset: () => '10:43 PM' })
  ).toBe('Gemini 4 Neon (High) is unavailable until 10:43 PM.')
})
