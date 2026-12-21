import { describe, expect, it } from 'vitest'
import { usageLimitOutcome } from './usage-limit-message'

describe('usageLimitOutcome', () => {
  it('reads a limit message and its reset, but not a report that mentions one', () => {
    expect(usageLimitOutcome('Claude AI usage limit reached|1767272400')).toMatchObject({
      kind: 'usage-limit',
      resetsAt: '2026-01-01T13:00:00.000Z'
    })
    expect(usageLimitOutcome("You've hit your limit · resets 3pm")).toMatchObject({
      resetsAt: expect.any(String)
    })
    expect(usageLimitOutcome('I added a pause for when you hit your usage limit.')).toBeNull()
  })
})

describe('reset times written for people', () => {
  // 14:00 in Madrid (UTC+1).
  const now = new Date('2026-01-10T13:00:00.000Z')
  const resetsAt = (tail: string, at = now): unknown =>
    usageLimitOutcome(`You've hit your limit · ${tail}`, at)

  it.each([
    ['resets 3pm (Europe/Madrid)', '2026-01-10T14:00:00.000Z'],
    ['resets 1pm (Europe/Madrid)', '2026-01-11T12:00:00.000Z'],
    ['resets at 15:30 (UTC)', '2026-01-10T15:30:00.000Z'],
    ['resets 12am (UTC)', '2026-01-11T00:00:00.000Z'],
    ['try again in 2 hours 5 minutes', '2026-01-10T15:05:00.000Z'],
    ['try again in 45 minutes', '2026-01-10T13:45:00.000Z']
  ])('%s', (tail, expected) => {
    expect(resetsAt(tail)).toMatchObject({ resetsAt: expected })
  })

  it('follows a daylight-saving change before the next occurrence', () => {
    const eve = new Date('2026-03-28T20:00:00.000Z')
    expect(resetsAt('resets 3pm (Europe/Madrid)', eve)).toMatchObject({
      resetsAt: '2026-03-29T13:00:00.000Z'
    })
  })

  it.each([
    'resets Jan 15 at 3pm',
    'resets 3pm (Mars/Olympus)',
    'resets 25:00',
    'resets 15',
    'try again in 2 days',
    'try again later'
  ])('leaves %s to the fallback', (tail) => {
    expect(resetsAt(tail)).toMatchObject({ resetsAt: null })
  })

  it('reads a reset with no zone in the host zone, not the engine machine zone', () => {
    const outcome = usageLimitOutcome("You've hit your limit · resets 3pm", now, 'Asia/Tokyo')
    expect(outcome).toMatchObject({
      resetsAt: '2026-01-11T06:00:00.000Z',
      resetZone: 'Asia/Tokyo'
    })
    expect(
      usageLimitOutcome("You've hit your limit · resets 3pm (UTC)", now, 'Asia/Tokyo')
    ).toMatchObject({
      resetsAt: '2026-01-10T15:00:00.000Z',
      resetZone: 'UTC'
    })
  })
})
