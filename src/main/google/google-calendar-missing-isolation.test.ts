import { expect, it } from 'vitest'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { AutomationGoogleTrigger } from '../../shared/automation-google-triggers'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { GoogleTriggerChecker } from './google-trigger-checker'
import type { GoogleTriggerState } from './google-trigger-state'

const NOW = Date.parse('2026-12-03T12:00:00Z')
const TEAM = 'team@example.test'
const A = 'a@example.test'
const B = 'b@example.test'

function fixture(status: number, phase: 'sync' | 'schedule') {
  let now = NOW
  let available = false
  let teamRule = true
  const attempted: number[] = []
  const delivered: AutomationRunEvent[] = []
  let state: GoogleTriggerState = { accounts: {}, listeners: {} }
  const rule = (id: string, account: string, calendar: string): AutomationGoogleTrigger => ({
    id,
    source: 'calendar',
    event: 'starting_soon',
    account,
    calendar,
    minutesBefore: 10
  })
  const api = (account: string): GoogleApi => ({
    email: account,
    get: async (_service, address, read) => {
      const url = new URL(address)
      const calendar = decodeURIComponent(url.pathname.split('/')[4] ?? '')
      const schedule = url.searchParams.has('timeMin')
      const minute = (now - NOW) / 60_000
      if (account === A && calendar === TEAM && schedule === (phase === 'schedule')) {
        attempted.push(minute)
        if (!available) {
          throw new GoogleToolError('Calendar unavailable', status)
        }
      }
      const start = new Date(now + 10 * 60_000).toISOString()
      const result = read(
        schedule
          ? {
              items: [
                {
                  id: calendar === 'primary' ? `healthy-${minute}` : `team-${minute}`,
                  start: { dateTime: start },
                  end: { dateTime: start }
                }
              ]
            }
          : { items: [{ id: 'changed' }], nextSyncToken: `token-${minute}` }
      )
      if (result === null) {
        throw new Error('Unexpected Calendar response')
      }
      return result
    },
    find: async () => null,
    send: async () => {
      throw new Error('Unexpected Google write')
    },
    bytes: async () => new Uint8Array()
  })
  const checker = new GoogleTriggerChecker({
    automations: () => [
      {
        id: 'remind',
        enabled: true,
        bot: { botId: 'assistant', runsIn: 'new', resultsTo: 'chat' },
        on: [
          ...(teamRule ? [rule('removed', A, TEAM)] : []),
          rule('healthy', A, 'primary'),
          rule('other-account', B, TEAM)
        ]
      }
    ],
    bots: () => [{ id: 'assistant', google: true }],
    accounts: () => [A, B],
    defaultAccount: async () => ({ email: A }),
    api,
    runForEvent: async (_id, event) => {
      delivered.push(event)
    },
    readState: () => state,
    writeState: (next) => {
      state = next
    },
    now: () => now,
    tickMs: 60_000
  })
  return {
    checker,
    attempted,
    delivered,
    tick: async (minute: number) => {
      now = NOW + minute * 60_000
      await checker.tick()
    },
    available: (value: boolean) => {
      available = value
    },
    teamRule: (value: boolean) => {
      teamRule = value
    }
  }
}

it('isolates missing calendars while retaining account-wide authentication and outage backoff', async () => {
  for (const phase of ['sync', 'schedule'] as const) {
    const run = fixture(404, phase)
    try {
      await run.tick(0)
      expect(run.delivered.map((event) => event.google)).toEqual([
        { account: A, ref: 'calendar:primary:event:healthy-0' },
        { account: B, ref: `calendar:${TEAM}:event:team-0` }
      ])
      await run.tick(1)
      expect(run.attempted).toEqual([0])
      await run.tick(5)
      expect(run.attempted).toEqual([0, 5])
      run.available(true)
      await run.tick(6)
      expect(run.attempted).toEqual([0, 5])
      await run.tick(15)
      expect(run.attempted).toEqual([0, 5, 15])
      expect(
        run.delivered.filter((event) => event.triggerId === 'healthy').map((e) => e.google?.ref)
      ).toEqual([0, 1, 5, 6, 15].map((minute) => `calendar:primary:event:healthy-${minute}`))
      expect(run.delivered.find((event) => event.triggerId === 'removed')?.google).toEqual({
        account: A,
        ref: `calendar:${TEAM}:event:team-15`
      })
      // Success resets failures. Removing the last listener also clears this calendar's pause.
      run.available(false)
      await run.tick(16)
      run.teamRule(false)
      await run.tick(17)
      run.available(true)
      run.teamRule(true)
      await run.tick(18)
      expect(run.attempted).toEqual([0, 5, 15, 16, 18])
      expect(run.delivered.at(-3)?.google).toEqual({
        account: A,
        ref: `calendar:${TEAM}:event:team-18`
      })
    } finally {
      run.checker.stop()
    }
  }
  for (const status of [401, 429, 503]) {
    const run = fixture(status, 'sync')
    try {
      await run.tick(0)
      await run.tick(0.5)
      expect(run.attempted).toEqual([0])
      expect(run.delivered.every((event) => event.google?.account === B)).toBe(true)
      run.available(true)
      const retry = status === 429 ? 1 : 5
      await run.tick(retry)
      expect(run.attempted).toEqual([0, retry])
      expect(
        run.delivered.filter((event) => event.triggerId === 'healthy').map((e) => e.google?.ref)
      ).toEqual([`calendar:primary:event:healthy-${retry}`])
    } finally {
      run.checker.stop()
    }
  }
})
