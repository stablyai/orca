import { expect, it, vi } from 'vitest'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { GoogleTriggerChecker } from './google-trigger-checker'
import type { GoogleTriggerState } from './google-trigger-state'

it('rebuilds a changed Calendar schedule after its first refresh failed', async () => {
  const start = Date.parse('2026-12-03T12:00:00Z')
  let now = start
  const delivered: AutomationRunEvent[] = []
  let state: GoogleTriggerState = { accounts: {}, listeners: {} }
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'owner@example.test',
    find: unexpected,
    send: unexpected,
    bytes: unexpected,
    get: async (_service, url, read) => {
      const schedule = new URL(url).searchParams.has('timeMin')
      if (schedule && now === start + 60_000) {
        throw new GoogleToolError('Calendar temporarily unavailable', 503)
      }
      const body = schedule
        ? {
            items:
              now === start
                ? []
                : [
                    {
                      id: 'planning',
                      summary: 'Planning',
                      start: { dateTime: '2026-12-03T12:12:00Z' },
                      end: { dateTime: '2026-12-03T12:42:00Z' }
                    }
                  ]
          }
        : {
            items: now === start + 60_000 ? [{ id: 'planning' }] : [],
            nextSyncToken: now === start ? 'first' : 'changed'
          }
      const parsed = read(body)
      if (parsed === null) {
        throw new Error('Unreadable Calendar fixture')
      }
      return parsed
    }
  }
  const checker = new GoogleTriggerChecker({
    automations: () => [
      {
        id: 'remind',
        enabled: true,
        bot: { botId: 'assistant', runsIn: 'new', resultsTo: 'chat' },
        on: [{ id: 'soon', source: 'calendar', event: 'starting_soon', minutesBefore: 10 }]
      }
    ],
    bots: () => [{ id: 'assistant', google: true }],
    accounts: () => ['owner@example.test'],
    defaultAccount: async () => ({ email: 'owner@example.test' }),
    api: () => api,
    runForEvent: async (_automationId, event) => {
      delivered.push(event)
    },
    readState: () => state,
    writeState: (value) => {
      state = value
    },
    now: () => now,
    tickMs: 60_000
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    await checker.tick() // Cache the initial empty schedule.
    now = start + 60_000
    await checker.tick() // Sync says it changed; rebuilding it fails.
    now = start + 6 * 60_000
    await checker.tick() // Backoff has ended, and the sync token reports no further changes.
    expect(delivered).toEqual([
      {
        triggerId: 'soon',
        source: 'calendar',
        event: 'starting_soon',
        key: 'calendar:primary:event:planning:owner@example.test:1796299920000:10',
        occurredAt: 1796299320000,
        place: 'Google Calendar (owner@example.test)',
        text: 'Planning\nStarts 2026-12-03T12:12:00.000Z',
        google: { account: 'owner@example.test', ref: 'calendar:primary:event:planning' }
      }
    ])
  } finally {
    checker.stop()
    warn.mockRestore()
  }
})
