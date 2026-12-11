import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationGoogleTrigger } from '../../shared/automation-google-triggers'
import { GoogleToolError, type GoogleApi } from './google-api-client'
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

const rule = (
  id: string,
  account: string,
  minutesBefore: number,
  calendar?: string
): AutomationGoogleTrigger => ({
  id,
  source: 'calendar',
  event: 'starting_soon',
  account,
  calendar,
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
    // Given back before the timer fires, the account starts its run.
    bot = { ...bot, googleAccounts: ['A@x.com'] }
    await runs[0]?.()
    expect(runForEvent).toHaveBeenCalledTimes(1)
    checker.stop()
  })

  it("keeps a sibling rule's timer for the same meeting when one rule moves", async () => {
    let rules = [rule('r1', 'a@x.com', 10), rule('r2', 'a@x.com', 10)]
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
    const siblingTimer = created.slice(1, 2)

    rules = [rule('r1', 'b@x.com', 10), rule('r2', 'a@x.com', 10)]
    await checker.tick()
    // r2 still waits on a without being set again; r1 moved to b.
    expect(siblingTimer.every((timer) => pending.has(timer))).toBe(true)
    checker.stop()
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

describe('Calendar reminders after a slow schedule read', () => {
  // The meeting starts at NOW + 10:50; the schedule read moves the clock by `readMs`.
  async function checkWithSlowRead(minutesBefore: number, checkAt: number, readMs: number) {
    let clock = checkAt
    const api = calendarApi('a@x.com')
    const readPage = api.get
    api.get = async (service, url, read) => {
      const page = await readPage(service, url, read)
      if (new URL(url).searchParams.has('timeMin')) {
        clock += readMs
      }
      return page
    }
    const timerDelays: number[] = []
    const runForEvent = vi.fn(async () => undefined)
    const checker = new GoogleTriggerChecker({
      automations: () => [
        {
          id: 'auto',
          enabled: true,
          bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
          on: [rule('r1', 'a@x.com', minutesBefore)]
        }
      ],
      bots: () => [{ id: 'b1', google: true }],
      accounts: () => ['a@x.com'],
      defaultAccount: async () => ({ email: 'a@x.com' }),
      api: () => api,
      runForEvent,
      readState: () => ({ accounts: {}, listeners: {} }),
      writeState: () => {},
      now: () => clock,
      tickMs: 60_000,
      setTimer: (_run, ms) => {
        timerDelays.push(ms)
        return setTimeout(() => {}, 0)
      }
    })
    await checker.tick()
    checker.stop()
    return { timerDelays, runs: runForEvent.mock.calls.length }
  }

  it('waits only for what is left of the reminder after the read', async () => {
    // Due at NOW + 50 s; the read ends at NOW + 20 s.
    expect(await checkWithSlowRead(10, NOW, 20_000)).toEqual({ timerDelays: [30_000], runs: 0 })
  })

  it('starts a reminder that came due during the read right away', async () => {
    // A zero-minute reminder due at NOW + 10:50; the check began 5 s before and the read took 10 s.
    const startMs = NOW + 10 * 60_000 + 50_000
    expect(await checkWithSlowRead(0, startMs - 5_000, 10_000)).toEqual({
      timerDelays: [],
      runs: 1
    })
  })
})

describe('rules without an account', () => {
  it('warns once while an unreadable default pauses them, and again after it recovers', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let fallback: Awaited<ReturnType<GoogleTriggerCheckerDeps['defaultAccount']>> = {
      unreadable: 'The saved file is damaged.',
      accounts: ['a@x.com', 'b@x.com']
    }
    let state: GoogleTriggerState = { accounts: {}, listeners: {} }
    const accountless: AutomationGoogleTrigger = { id: 'r', source: 'gmail', event: 'new_email' }
    const checker = new GoogleTriggerChecker({
      automations: () => [
        {
          id: 'auto',
          enabled: true,
          bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
          on: [accountless]
        }
      ],
      bots: () => [{ id: 'b1', google: true }],
      accounts: () => ['a@x.com', 'b@x.com'],
      defaultAccount: async () => fallback,
      api: (account) => calendarApi(account),
      runForEvent: async () => undefined,
      readState: () => state,
      writeState: (next) => {
        state = next
      },
      now: () => NOW,
      tickMs: 120_000
    })
    const paused = () => warn.mock.calls.filter(([line]) => String(line).includes('paused')).length
    await checker.tick()
    await checker.tick()
    expect(paused()).toBe(1)
    fallback = { email: 'a@x.com' }
    await checker.tick()
    fallback = { unreadable: 'The saved file is damaged.', accounts: ['a@x.com', 'b@x.com'] }
    await checker.tick()
    expect(paused()).toBe(2)
    checker.stop()
    warn.mockRestore()
  })
})

describe('Calendar schedule refresh', () => {
  it('rebuilds a changed schedule after its first rebuild failed', async () => {
    let now = NOW
    const startsAt = new Date(NOW + 12 * 60_000).toISOString()
    const get: GoogleApi['get'] = async (_service, url, read) => {
      const schedule = new URL(url).searchParams.has('timeMin')
      if (schedule && now === NOW + 60_000) {
        throw new GoogleToolError('Calendar temporarily unavailable', 503)
      }
      const body = schedule
        ? { items: now === NOW ? [] : [{ id: 'planning', start: { dateTime: startsAt } }] }
        : {
            items: now === NOW + 60_000 ? [{ id: 'planning' }] : [],
            nextSyncToken: now === NOW ? 'first' : 'changed'
          }
      const value = read(body)
      if (value === null) {
        throw new Error('unexpected page')
      }
      return value
    }
    const delivered: string[] = []
    let state: GoogleTriggerState = { accounts: {}, listeners: {} }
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
      defaultAccount: async () => ({ email: 'a@x.com' }),
      api: (account) => ({ ...calendarApi(account), get }),
      runForEvent: async (_automationId, event) => {
        delivered.push(event.key)
      },
      readState: () => state,
      writeState: (next) => {
        state = next
      },
      now: () => now,
      tickMs: 60_000
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await checker.tick()
    // The sync token advances past the change, but rebuilding the schedule fails.
    now = NOW + 60_000
    await checker.tick()
    // Sync now reports nothing new, so only a dropped stale schedule gets rebuilt.
    now = NOW + 6 * 60_000
    await checker.tick()
    expect(delivered).toEqual([expect.stringContaining('calendar:primary:event:planning:a@x.com')])
    checker.stop()
    warn.mockRestore()
  })
})

describe('Calendar failures on one calendar', () => {
  const TEAM = 'team@group.calendar.google.com'

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // a@x.com listens on its primary and on TEAM, b@x.com on TEAM; a@x.com's TEAM fails while unavailable.
  function failingTeamCalendar(status: number, phase: 'sync' | 'schedule') {
    let now = NOW
    let available = false
    const requests: string[] = []
    const delivered: string[] = []
    const checker = new GoogleTriggerChecker({
      automations: () => [
        {
          id: 'auto',
          enabled: true,
          bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
          // 11 minutes before a meeting 10 min 50 s away is already due, so a check fires it at once.
          on: [
            rule('team', 'a@x.com', 11, TEAM),
            rule('primary', 'a@x.com', 11),
            rule('other', 'b@x.com', 11, TEAM)
          ]
        }
      ],
      bots: () => [{ id: 'b1', google: true }],
      accounts: () => ['a@x.com', 'b@x.com'],
      defaultAccount: async () => ({ email: 'a@x.com' }),
      api: (account) => {
        const api = calendarApi(account)
        return {
          ...api,
          get: async (service, url, read) => {
            const address = new URL(url)
            const calendar = decodeURIComponent(address.pathname.split('/')[4] ?? '')
            const kind = address.searchParams.has('timeMin') ? 'schedule' : 'sync'
            requests.push(`${(now - NOW) / 60_000} ${account} ${calendar} ${kind}`)
            if (!available && account === 'a@x.com' && calendar === TEAM && kind === phase) {
              throw new GoogleToolError('Calendar unavailable', status)
            }
            return api.get(service, url, read)
          }
        }
      },
      runForEvent: async (_automationId, event) => {
        delivered.push(event.key)
      },
      readState: () => ({ accounts: {}, listeners: {} }),
      writeState: () => {},
      now: () => now,
      tickMs: 60_000
    })
    return {
      checker,
      delivered,
      // Minutes at which a request of this kind went to the calendar.
      requested: (account: string, calendar: string, kind: 'sync' | 'schedule') =>
        requests
          .filter((line) => line.endsWith(` ${account} ${calendar} ${kind}`))
          .map((line) => Number(line.split(' ')[0])),
      tick: async (minute: number) => {
        now = NOW + minute * 60_000
        await checker.tick()
      },
      recover: () => {
        available = true
      }
    }
  }

  it.each(['sync', 'schedule'] as const)(
    'backs off only the missing calendar when its %s returns 404',
    async (phase) => {
      const run = failingTeamCalendar(404, phase)
      for (const minute of [0, 1, 5, 6]) {
        await run.tick(minute)
      }
      expect(run.requested('a@x.com', TEAM, phase)).toEqual([0, 5])
      expect(run.requested('a@x.com', 'primary', 'sync')).toEqual([0, 1, 5, 6])
      expect(run.delivered).toEqual([
        expect.stringContaining('calendar:primary:event:standup:a@x.com'),
        expect.stringContaining(`calendar:${TEAM}:event:standup:b@x.com`)
      ])
      run.checker.stop()
    }
  )

  it('checks a missing calendar every tick again once it is back', async () => {
    const run = failingTeamCalendar(404, 'sync')
    await run.tick(0)
    run.recover()
    await run.tick(5)
    await run.tick(6)
    expect(run.requested('a@x.com', TEAM, 'sync')).toEqual([0, 5, 6])
    expect(run.delivered).toContainEqual(
      expect.stringContaining(`calendar:${TEAM}:event:standup:a@x.com`)
    )
    run.checker.stop()
  })

  it.each([401, 429, 503])('pauses every calendar on the account after a %s', async (status) => {
    const run = failingTeamCalendar(status, 'sync')
    await run.tick(0)
    await run.tick(0.5)
    expect(run.requested('a@x.com', TEAM, 'sync')).toEqual([0])
    expect(run.requested('a@x.com', 'primary', 'sync')).toEqual([])
    expect(run.delivered).toEqual([
      expect.stringContaining(`calendar:${TEAM}:event:standup:b@x.com`)
    ])
    run.recover()
    const retry = status === 429 ? 1 : 5
    await run.tick(retry)
    expect(run.requested('a@x.com', 'primary', 'sync')).toEqual([retry])
    run.checker.stop()
  })
})
