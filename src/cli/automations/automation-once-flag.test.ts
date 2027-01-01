import { expect, it } from 'vitest'
import { getOnceFlags } from './automation-once-flag'

it('reads --by on the --timezone clock unless the text names its own offset', () => {
  const deadlines: [string, string][] = [
    ['Jul 6 2099 17:00', '2099-07-06T21:00:00.000Z'],
    ['2099-01-06 5:00 PM', '2099-01-06T22:00:00.000Z'],
    ['17:00 6-Jul-2099', '2099-07-06T21:00:00.000Z'],
    ['17:00 Jul-6 2099', '2099-07-06T21:00:00.000Z'],
    ['17:00 2099-07', '2099-07-01T21:00:00.000Z'],
    ['Jul 6 2099 17:00 (EST)', '2099-07-06T21:00:00.000Z'],
    ['2099-07-06t17:00', '2099-07-06T21:00:00.000Z'],
    ['Jul 6 2099 17:00 PST', '2099-07-07T01:00:00.000Z'],
    ['Jul 6 2099 17:00Z', '2099-07-06T17:00:00.000Z'],
    ['Jul 6 2099 17:00 GMT-05-030', '2099-07-06T17:30:00.000Z'],
    ['Jul 6 2099 17:0 +05:30', '2099-07-06T11:30:00.000Z'],
    ['17:00 2099-07-06+05:30', '2099-07-06T11:30:00.000Z']
  ]
  const actual = deadlines.map(([by]): [string, string] => {
    const flags = new Map<string, string | boolean>([
      ['once', true],
      ['by', by],
      ['timezone', 'America/New_York']
    ])
    return [by, new Date(getOnceFlags(flags)?.by ?? Number.NaN).toISOString()]
  })
  expect(actual).toEqual(deadlines)
})

it("reads an edit's --by on the time zone its automation was given", () => {
  const flags = new Map<string, string | boolean>([
    ['once', true],
    ['by', '2099-07-06T17:00']
  ])
  const saved = { timezone: 'America/New_York', timezoneExplicit: true }
  expect(getOnceFlags(flags, saved)).toEqual({ by: Date.parse('2099-07-06T21:00:00Z') })
  flags.set('timezone', 'Asia/Tokyo')
  expect(getOnceFlags(flags, saved)).toEqual({ by: Date.parse('2099-07-06T08:00:00Z') })
})
