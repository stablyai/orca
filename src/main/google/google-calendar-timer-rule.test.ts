import { expect, it } from 'vitest'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { AutomationGoogleTrigger } from '../../shared/automation-google-triggers'
import type { GoogleApi } from './google-api-client'
import { GoogleTriggerChecker } from './google-trigger-checker'
import type { GoogleTriggerState } from './google-trigger-state'

it('revalidates a pending Calendar timer against the current rule and resolved account', async () => {
  for (const change of [
    'delay',
    'mutated-delay',
    'calendar',
    'account',
    'default',
    'unchanged',
    'zero'
  ] as const) {
    let now = Date.parse('2026-12-03T12:00:00Z')
    let account = 'a@example.test'
    let rule: AutomationGoogleTrigger = {
      id: 'soon',
      source: 'calendar',
      event: 'starting_soon',
      minutesBefore: change === 'zero' ? 0 : 10
    }
    const start = change === 'zero' ? '2026-12-03T12:00:50Z' : '2026-12-03T12:10:50Z'
    const delivered: AutomationRunEvent[] = []
    const callbacks: (() => void)[] = []
    const handles: ReturnType<typeof setTimeout>[] = []
    let state: GoogleTriggerState = { accounts: {}, listeners: {} }
    const api = (email: string): GoogleApi => ({
      email,
      get: async (_service, url, read) => {
        const value = read(
          new URL(url).searchParams.has('timeMin')
            ? { items: [{ id: 'standup', start: { dateTime: start }, end: { dateTime: start } }] }
            : { items: [], nextSyncToken: 'token' }
        )
        if (value === null) {
          throw new Error('Unexpected Calendar response')
        }
        return value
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
          on: [rule]
        }
      ],
      bots: () => [{ id: 'assistant', google: true }],
      accounts: () => ['a@example.test', 'b@example.test'],
      defaultAccount: async () => ({ email: account }),
      api,
      runForEvent: async (_id, event) => {
        delivered.push(event)
      },
      readState: () => state,
      writeState: (next) => {
        state = next
      },
      now: () => now,
      tickMs: 60_000,
      setTimer: (run) => {
        callbacks.push(run)
        const handle = setTimeout(() => {}, 3_600_000)
        handles.push(handle)
        return handle
      }
    })
    try {
      await checker.tick()
      expect(callbacks).toHaveLength(1)
      if (change === 'delay') {
        rule = { ...rule, minutesBefore: 5 }
      } else if (change === 'mutated-delay') {
        rule.minutesBefore = 5
      } else if (change === 'calendar') {
        rule = { ...rule, calendar: 'team@example.test' }
      } else if (change === 'account') {
        rule = { ...rule, account: 'b@example.test' }
      } else if (change === 'default') {
        account = 'b@example.test'
      }
      now = Date.parse('2026-12-03T12:00:50Z')
      await callbacks[0]?.()
      if (change !== 'unchanged' && change !== 'zero') {
        expect(delivered).toEqual([])
      }
      await checker.tick()
      if (change === 'delay' || change === 'mutated-delay') {
        expect(delivered).toEqual([])
        now = Date.parse('2026-12-03T12:05:50Z')
        await checker.tick()
      }
      expect(delivered).toHaveLength(1)
      expect(delivered[0]?.google).toEqual({
        account: change === 'account' || change === 'default' ? 'b@example.test' : 'a@example.test',
        ref:
          change === 'calendar'
            ? 'calendar:team@example.test:event:standup'
            : 'calendar:primary:event:standup'
      })
      expect(new Date(delivered[0]?.occurredAt ?? Number.NaN).toISOString()).toBe(
        change === 'delay' || change === 'mutated-delay'
          ? '2026-12-03T12:05:50.000Z'
          : '2026-12-03T12:00:50.000Z'
      )
    } finally {
      checker.stop()
      handles.forEach(clearTimeout)
    }
  }
})
