import { expect, it } from 'vitest'
import { subjectPhrase } from './bot-automation-event-places'

// A thread in Teams has no name, so without its channel's the list can't tell two such rules apart.
it('names the channel of a rule about one thread in Teams', () => {
  const channel = 'teams:11111111-1111-4111-8111-111111111111:19%3Aharbor%40thread.tacv2'
  const rule = {
    id: 't2',
    source: 'teams',
    event: 'message',
    in: [channel],
    subject: `${channel}:1700000000000`
  } as const
  const named = (names?: Record<string, string>, places: string[] = [channel]) =>
    subjectPhrase({ ...rule, in: places, ...(names ? { names } : {}) })
  expect(named({ [channel]: 'Harbor walk' })).toBe('in a thread in Harbor walk')
  expect(named()).toBe('in a thread in a Microsoft Teams channel')
  expect(named({ 'teams:other': 'Orchard' }, ['teams:other'])).toBe(
    'in a thread in a Microsoft Teams channel'
  )
})
