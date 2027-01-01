import { describe, expect, it, vi } from 'vitest'
import type { AutomationGoogleTrigger } from '#shared/automation-google-triggers'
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
    // Given back before the timer fires, the account starts its run.
    bot = { ...bot, googleAccounts: ['A@x.com'] }
    await runs[0]?.()
    expect(runForEvent).toHaveBeenCalledTimes(1)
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

describe('Gmail from= rules start only on a sender Gmail confirmed', () => {
  const ANN = 'ann@sender.example'
  const DKIM = 'dkim=pass header.i=@sender.example header.s=google header.b=ab'
  const DMARC = 'dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=sender.example'
  const VIA_GROUP =
    'arc=pass (i=1 spf=pass dkim=pass dkdomain=sender.example); spf=pass smtp.mailfrom=help+x@work.example'

  // What one check hands to the automation for a mail with these Authentication-Results, topmost first.
  async function outcome(results: string[], from = [`Ann <${ANN}>`], extraRules: object[] = []) {
    const message = { id: 'm1', threadId: 't1', labelIds: ['INBOX'] }
    const headers = [
      ...results.map((value) => ({ name: 'Authentication-Results', value })),
      ...from.map((value) => ({ name: 'From', value })),
      { name: 'Subject', value: 'Private subject' }
    ]
    const api: GoogleApi = {
      ...calendarApi('a@x.com'),
      find: async (_service, url, read) =>
        read(
          url.includes('/history')
            ? { historyId: '2', history: [{ messagesAdded: [{ message }] }] }
            : {
                ...message,
                internalDate: String(NOW),
                snippet: 'Private words',
                payload: { headers }
              }
        )
    }
    const gmail = { source: 'gmail', event: 'new_email', account: 'a@x.com' } as const
    const handed: Parameters<GoogleTriggerCheckerDeps['runForEvent']>[] = []
    const checker = new GoogleTriggerChecker({
      automations: () => [
        {
          id: 'auto',
          enabled: true,
          bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
          on: [
            { ...gmail, id: 'ann', from: [ANN] },
            { ...gmail, id: 'bob', from: ['bob@other.example'] },
            ...extraRules.map((extra) => ({ ...gmail, id: 'extra', ...extra }))
          ]
        }
      ],
      bots: () => [{ id: 'b1', google: true }],
      accounts: () => ['a@x.com'],
      defaultAccount: async () => ({ email: 'a@x.com' }),
      api: () => api,
      runForEvent: async (...args) => {
        handed.push(args)
      },
      readState: () => ({
        accounts: { 'a@x.com': { historyId: '1' } },
        listeners: { 'b1 a@x.com': 0 }
      }),
      writeState: () => {},
      now: () => NOW,
      tickMs: 60_000
    })
    await checker.tick()
    checker.stop()
    return handed
  }
  const google = (...parts: string[]) => `mx.google.com;\r\n       ${parts.join(';\r\n       ')}`
  const verdict = async (results: string[], from?: string[]) =>
    (await outcome(results, from)).map(([, , skip]) => (skip ? 'skipped' : 'started'))

  it('starts on DMARC, or a DKIM signature of exactly the From domain', async () => {
    expect(await verdict([google(DKIM, DMARC)])).toEqual(['started'])
    expect(await verdict([google(DKIM, VIA_GROUP)])).toEqual(['started'])
    expect(
      await verdict([google(DKIM, VIA_GROUP, 'dmarc=none header.from=sender.example')])
    ).toEqual(['started'])
    expect(await verdict([google('dkim=pass header.d=sender.example')])).toEqual(['started'])
  })

  it.each([
    ['no results at all', []],
    [
      'another domain signed',
      [google('dkim=pass header.i=@other.example; spf=pass smtp.mailfrom=x@other.example')]
    ],
    [
      'only the Google default key signed',
      [google(`dkim=pass header.i=@sender-example.20230601.gappssmtp.com; ${VIA_GROUP}`)]
    ],
    [
      'the signature broke on the way',
      [google(`dkim=neutral (body hash did not verify) header.i=@sender.example; ${VIA_GROUP}`)]
    ],
    ['only SPF passed', [google(`spf=pass smtp.mailfrom=${ANN}`)]],
    [
      'a longer domain',
      [
        google(
          'dkim=pass header.i=@sender.example.other.com; dkim=pass header.i=@my-sender.example'
        )
      ]
    ],
    ['a subdomain signed', [google('dkim=pass header.i=@mail.sender.example')]],
    ['a character outside ASCII', [google('dkim=pass header.i=@sender.example header.s=é')]],
    [
      'one part names two signers',
      [google('dkim=pass header.i=@other.example header.i=@sender.example header.s=s1')]
    ],
    ['DMARC failed', [google(DKIM, 'dmarc=fail (p=NONE) header.from=sender.example')]],
    ['DMARC is about another domain', [google(DKIM, 'dmarc=pass header.from=other.example')]],
    ['two DMARC results', [google(DMARC, DMARC)]],
    [
      'results below the topmost',
      [google('spf=none smtp.mailfrom=x@other.example'), google(DKIM, DMARC)]
    ],
    ['results from another server', [`mx.other.example; ${DKIM}; ${DMARC}`]],
    ['a server name that only starts alike', [`mx.google.com.other.example; ${DMARC}`]],
    ['a quote that never ends', [google('spf=pass smtp.mailfrom="x', DKIM)]],
    ['a comment that never ends', [google('spf=pass (x', DKIM)]],
    ['a nested comment', [google('spf=pass (x (y) z)', DKIM)]],
    ['a backslash outside quotes', [google('spf=pass (x \\) y)', DKIM)]]
  ])('skips when %s', async (_case, results) => {
    expect(await verdict(results)).toEqual(['skipped'])
  })

  it('starts nothing on a second From header or several addresses in it', async () => {
    const passed = [google(DKIM, DMARC)]
    expect(await verdict(passed, [`Ann <${ANN}>`, 'x@other.example'])).toEqual(['skipped'])
    expect(await verdict(passed, [`${ANN}, x@other.example`])).toEqual([])
    expect(await verdict(passed, [`<x@other.example> <${ANN}>`])).toEqual([])
    expect(await verdict(passed, ["'Ann' via Help <help@work.example>"])).toEqual([])
  })

  it('hands on a skipped mail without its words, and never beside a rule that starts', async () => {
    const [skipped] = await outcome([])
    expect(skipped?.[2]).toMatchObject({ skip: { errorCode: 'mailSenderNotConfirmed' } })
    expect(skipped?.[1]).toEqual({
      triggerId: 'ann',
      source: 'gmail',
      event: 'new_email',
      key: 'gmail:a@x.com:m1',
      occurredAt: NOW,
      place: 'Gmail (a@x.com)'
    })
    const beside = await outcome([], undefined, [{ subjectContains: 'subject' }])
    expect(beside.map(([, event, skip]) => [event.triggerId, skip])).toEqual([['extra', undefined]])
  })
})

describe('calendar timers for canceled and rescheduled meetings', () => {
  it('cancels a pending timer when a meeting is canceled or rescheduled before it fires', async () => {
    const startMs = Date.parse('2026-06-01T10:00:30Z')
    let now = Date.parse('2026-06-01T10:00:00Z')
    let items: {
      id: string
      summary: string
      status?: string
      start: { dateTime: string }
    }[] = [
      { id: 'mtg-1', summary: 'Standup', start: { dateTime: new Date(startMs).toISOString() } }
    ]
    let syncToken = 'tok-1'
    const scheduled: { run: () => void | Promise<void>; cleared: boolean }[] = []
    const runs: string[] = []
    const api: GoogleApi = {
      email: 'a@x.com',
      send: () => Promise.reject(new Error('unexpected send')),
      bytes: () => Promise.reject(new Error('unexpected bytes')),
      find: () => Promise.reject(new Error('unexpected find')),
      get: async (_service, rawUrl, read) => {
        const url = new URL(rawUrl)
        if (url.searchParams.get('fields') === 'items(id),nextPageToken,nextSyncToken') {
          return read({
            items: syncToken === 'tok-1' ? [{ id: 'mtg-1' }] : [{ id: 'mtg-1' }],
            nextSyncToken: syncToken
          })!
        }
        return read({ items })!
      }
    }
    let state = { accounts: {}, listeners: {} }
    const checker = new GoogleTriggerChecker({
      automations: () => [
        {
          id: 'auto-cal',
          enabled: true,
          bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
          on: [{ source: 'calendar', event: 'starting_soon', id: 'r1', minutesBefore: 0 }]
        }
      ],
      bots: () => [{ id: 'b1', google: true }],
      accounts: () => ['a@x.com'],
      defaultAccount: async () => ({ email: 'a@x.com' }),
      api: () => api,
      runForEvent: async (_automationId, event) => {
        runs.push(event.key)
      },
      readState: () => state,
      writeState: (next) => {
        state = next
      },
      now: () => now,
      tickMs: 60_000,
      setTimer: (run) => {
        const entry = { run, cleared: false }
        scheduled.push(entry)
        return Object.assign(entry, { unref: () => {} }) as unknown as ReturnType<typeof setTimeout>
      },
      clearTimer: (timer) => {
        ;(timer as unknown as { cleared: boolean }).cleared = true
      }
    })

    // First tick schedules the timer for 10:00:30.
    await checker.tick()
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0]!.cleared).toBe(false)

    // Meeting is canceled before the timer fires; next tick clears the timer.
    now = Date.parse('2026-06-01T10:00:10Z')
    syncToken = 'tok-2'
    items = [
      {
        id: 'mtg-1',
        summary: 'Standup',
        status: 'cancelled',
        start: { dateTime: new Date(startMs).toISOString() }
      }
    ]
    await checker.tick()
    expect(scheduled[0]!.cleared).toBe(true)

    // Even if the timer callback was already queued, it must not fire.
    now = startMs
    await scheduled[0]!.run()
    expect(runs).toEqual([])

    // Rescheduling removes the old timer when the new time is outside the tick window.
    const rescheduledStartMs = Date.parse('2026-06-01T10:00:45Z')
    now = Date.parse('2026-06-01T10:00:15Z')
    syncToken = 'tok-3'
    items = [
      {
        id: 'mtg-1',
        summary: 'Standup',
        start: { dateTime: new Date(rescheduledStartMs).toISOString() }
      }
    ]
    await checker.tick()
    expect(scheduled).toHaveLength(2)
    expect(scheduled[1]!.cleared).toBe(false)

    now = Date.parse('2026-06-01T10:00:25Z')
    syncToken = 'tok-4'
    items = [
      {
        id: 'mtg-1',
        summary: 'Standup',
        start: { dateTime: new Date(Date.parse('2026-06-01T11:00:00Z')).toISOString() }
      }
    ]
    await checker.tick()
    expect(scheduled[1]!.cleared).toBe(true)
    now = rescheduledStartMs
    await scheduled[1]!.run()
    expect(runs).toEqual([])

    checker.stop()
  })
})
