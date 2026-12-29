import { describe, expect, it, vi } from 'vitest'
import type { AutomationGoogleTrigger } from '../../shared/automation-google-triggers'
import type { GoogleApi } from './google-api-client'
import { GoogleTriggerChecker, type GoogleTriggerCheckerDeps } from './google-trigger-checker'
import type { GoogleTriggerState } from './google-trigger-state'

const NOW = Date.parse('2026-11-22T12:00:00Z')

// One meeting starting 10 min 50 s from now: 10- and 9-minute rules are both due within a 2-minute check.
function calendarApi(email: string): GoogleApi {
  const startsAt = new Date(NOW + 10 * 60_000 + 50_000).toISOString()
  const get: GoogleApi['get'] = async (_service, url, read) => {
    const body = new URL(url).searchParams.has('timeMin')
      ? { items: [{ id: 'standup', start: { dateTime: startsAt }, end: { dateTime: startsAt } }] }
      : { items: [], nextSyncToken: 'token' }
    const value = read(body)
    if (value === null) {
      throw new Error('unexpected page')
    }
    return value
  }
  return {
    email,
    get,
    find: async () => null,
    send: async () => {
      throw new Error('no writes')
    },
    bytes: async () => new Uint8Array()
  }
}

const rule = (id: string, account: string, minutesBefore: number): AutomationGoogleTrigger => ({
  id,
  source: 'calendar',
  event: 'starting_soon',
  account,
  minutesBefore
})

describe('Calendar timers follow their rule', () => {
  it("drops a moved rule's timer even while another rule still listens on its old account", async () => {
    let rules = [rule('r1', 'a@x.com', 10), rule('r2', 'a@x.com', 9)]
    const created: ReturnType<typeof setTimeout>[] = []
    const pending = new Set<ReturnType<typeof setTimeout>>()
    let state: GoogleTriggerState = { accounts: {}, listeners: {} }
    const deps: GoogleTriggerCheckerDeps = {
      automations: () => [
        {
          id: 'auto',
          enabled: true,
          bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
          on: rules
        }
      ],
      bots: () => [{ id: 'b1', google: true }],
      accounts: () => ['a@x.com', 'b@x.com'],
      defaultAccount: async () => ({ email: 'a@x.com' }),
      api: (account) => calendarApi(account),
      runForEvent: async () => undefined,
      readState: () => state,
      writeState: (next) => {
        state = next
      },
      now: () => NOW,
      tickMs: 120_000,
      // Real handles that never fire during the test; stop() clears whatever is left.
      setTimer: (run) => {
        const timer = setTimeout(run, 3_600_000)
        created.push(timer)
        pending.add(timer)
        return timer
      },
      clearTimer: (timer) => {
        clearTimeout(timer)
        pending.delete(timer)
      }
    }
    const checker = new GoogleTriggerChecker(deps)
    await checker.tick()
    expect(pending.size).toBe(2)
    // Created in rule order: r2's timer on a is the second.
    const movedRuleTimer = created.slice(1, 2)

    rules = [rule('r1', 'a@x.com', 10), rule('r2', 'b@x.com', 9)]
    await checker.tick()
    // r1 on a, and r2's new timer on b; r2's timer on a is gone.
    expect(pending.size).toBe(2)
    expect(movedRuleTimer.some((timer) => pending.has(timer))).toBe(false)
    checker.stop()
  })

  it("starts a timer's run only while its account is still on the bot", async () => {
    let bot: { id: string; google: boolean; googleAccounts?: string[] } = {
      id: 'b1',
      google: true,
      googleAccounts: ['a@x.com']
    }
    const runs: ((() => void) | undefined)[] = []
    const runForEvent = vi.fn(async () => undefined)
    const checker = new GoogleTriggerChecker({
      automations: () => [
        {
          id: 'auto',
          enabled: true,
          bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
          on: [rule('r1', 'a@x.com', 10)]
        }
      ],
      bots: () => [bot],
      accounts: () => ['a@x.com', 'b@x.com'],
      defaultAccount: async () => ({ email: 'a@x.com' }),
      api: (account) => calendarApi(account),
      runForEvent,
      readState: () => ({ accounts: {}, listeners: {} }),
      writeState: () => {},
      now: () => NOW,
      tickMs: 120_000,
      setTimer: (run) => {
        runs.push(run)
        return setTimeout(() => {}, 0)
      }
    })
    await checker.tick()
    expect(runs).toHaveLength(1)
    bot = { ...bot, googleAccounts: ['b@x.com'] }
    await runs[0]?.()
    expect(runForEvent).not.toHaveBeenCalled()
    // Once the account is allowed again, a newly scheduled timer can run.
    bot = { ...bot, googleAccounts: ['A@x.com'] }
    await checker.tick()
    await runs[1]?.()
    expect(runForEvent).toHaveBeenCalledTimes(1)
    checker.stop()
  })

  it('does not run a timer whose event was removed while the callback checked its rule', async () => {
    const pendingRead = Promise.withResolvers<{ email: string }>()
    let holdNextRuleRead = false
    const timers: (() => void | Promise<void>)[] = []
    const dispatched: string[] = []
    const state: GoogleTriggerState = { accounts: {}, listeners: {} }
    let now = NOW
    let cancelled = false
    const startsAt = '2026-11-22T12:10:50Z'
    const otherStart = '2026-11-22T12:11:00Z'
    const api: GoogleApi = {
      ...calendarApi('a@x.com'),
      get: async (_service, url, read) => {
        const params = new URL(url).searchParams
        const body = params.has('timeMin')
          ? {
              items: [
                cancelled
                  ? { id: 'standup', status: 'cancelled' }
                  : { id: 'standup', start: { dateTime: startsAt } },
                { id: 'handoff', start: { dateTime: otherStart } }
              ]
            }
          : { items: cancelled ? [{ id: 'standup' }] : [], nextSyncToken: 'token' }
        const value = read(body)
        if (value === null) {
          throw new Error('unexpected Calendar response')
        }
        return value
      }
    }
    const checker = new GoogleTriggerChecker({
      automations: () => [
        {
          id: 'auto',
          enabled: true,
          bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
          on: [rule('r1', 'a@x.com', 10)]
        }
      ],
      bots: () => [{ id: 'b1', google: true }],
      accounts: () => ['a@x.com'],
      defaultAccount: async () => {
        if (holdNextRuleRead) {
          holdNextRuleRead = false
          return pendingRead.promise
        }
        return { email: 'a@x.com' }
      },
      api: () => api,
      runForEvent: async (_id, event) => {
        if (event.google) {
          dispatched.push(event.google.ref)
        }
      },
      readState: () => state,
      writeState: () => {},
      now: () => now,
      tickMs: 120_000,
      setTimer: (run) => {
        timers.push(run)
        return setTimeout(() => {}, 0)
      }
    })
    try {
      await checker.tick()
      holdNextRuleRead = true
      now += 50_000
      const staleCallback = timers[0]()
      cancelled = true
      await checker.tick()
      pendingRead.resolve({ email: 'a@x.com' })
      await staleCallback
      now += 10_000
      await timers[1]()
      expect(dispatched).toEqual(['calendar:primary:event:handoff'])
    } finally {
      pendingRead.resolve({ email: 'a@x.com' })
      checker.stop()
    }
  })

  const accountless: AutomationGoogleTrigger = {
    id: 'r1',
    source: 'calendar',
    event: 'starting_soon',
    minutesBefore: 10
  }
  it.each([
    {
      change: 'its delay',
      edited: { ...accountless, minutesBefore: 5 },
      fallback: 'a@x.com',
      runs: 0
    },
    {
      change: 'its calendar',
      edited: { ...accountless, calendar: 'team@x.com' },
      fallback: 'a@x.com',
      runs: 0
    },
    { change: 'the default account', edited: accountless, fallback: 'b@x.com', runs: 0 },
    { change: 'nothing', edited: accountless, fallback: 'a@x.com', runs: 1 }
  ])(
    'checks the current rule when a timer fires after $change changed',
    async ({ edited, fallback, runs }) => {
      let current = accountless
      let defaultAccount = 'a@x.com'
      const timers: (() => void | Promise<void>)[] = []
      const runForEvent = vi.fn(async () => undefined)
      const checker = new GoogleTriggerChecker({
        automations: () => [
          {
            id: 'auto',
            enabled: true,
            bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
            on: [current]
          }
        ],
        bots: () => [{ id: 'b1', google: true }],
        accounts: () => ['a@x.com', 'b@x.com'],
        defaultAccount: async () => ({ email: defaultAccount }),
        api: (account) => calendarApi(account),
        runForEvent,
        readState: () => ({ accounts: {}, listeners: {} }),
        writeState: () => {},
        now: () => NOW,
        tickMs: 120_000,
        setTimer: (run) => {
          timers.push(run)
          return setTimeout(() => {}, 0)
        }
      })
      await checker.tick()
      expect(timers).toHaveLength(1)
      current = edited
      defaultAccount = fallback
      await timers[0]?.()
      expect(runForEvent).toHaveBeenCalledTimes(runs)
      checker.stop()
    }
  )
})
