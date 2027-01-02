import { describe, expect, it, vi } from 'vitest'
import type { AutomationGoogleTrigger } from '#shared/automation-google-triggers'
import { DeliverAgainError } from '#shared/connectors/deliver-again-error'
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

// Waited for, a bot that is being moved would hold up every other bot; taken for run, its event is lost.
it('keeps an event due for a bot that is being moved, and goes on with the others', async () => {
  let isMoving = true
  let now = NOW
  const ran: string[] = []
  const state: GoogleTriggerState = { accounts: {}, listeners: {} }
  const checker = new GoogleTriggerChecker({
    automations: () =>
      ['leaving', 'other'].map((botId) => ({
        id: botId,
        enabled: true,
        bot: { botId, runsIn: 'new', resultsTo: 'chat' },
        on: [rule(botId, 'a@x.com', 15)]
      })),
    bots: () => ['leaving', 'other'].map((id) => ({ id, google: true })),
    accounts: () => ['a@x.com'],
    defaultAccount: async () => ({ email: 'a@x.com' }),
    api: () => calendarApi('a@x.com'),
    runForEvent: async (id) => {
      if (isMoving && id === 'leaving') {
        throw new DeliverAgainError()
      }
      ran.push(id)
    },
    readState: () => state,
    writeState: () => {},
    now: () => now,
    tickMs: 60_000
  })
  await checker.tick()
  // The meeting has started by then.
  now += 15 * 60_000
  await checker.tick()
  expect(ran).toEqual(['other'])
  isMoving = false
  await checker.tick()
  await checker.tick()
  expect(ran).toEqual(['other', 'leaving'])
  checker.stop()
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

describe('Gmail rules while an account cannot be used', () => {
  // Rules on a@x.com (named, and by default) and on b@x.com, which always works. Each mail's subject is its id.
  function mailboxes(namedRule: { subjectContains?: string } = {}) {
    let now = NOW
    let state: GoogleTriggerState = { accounts: {}, listeners: {} }
    const mail: { id: string; to: string; at: number }[] = []
    const started: string[] = []
    const world = { usable: true, enabled: true }
    const api = (account: string): GoogleApi => {
      const inbox = mail.filter(({ to }) => to === account)
      const answer = (url: string): unknown => {
        const { pathname, searchParams } = new URL(url)
        const historyId = String(1 + inbox.length)
        if (pathname.endsWith('/profile')) {
          return { historyId }
        }
        if (pathname.endsWith('/history')) {
          const added = inbox.slice(Number(searchParams.get('startHistoryId')) - 1)
          const from = Number(searchParams.get('pageToken') ?? 0)
          const page = added.slice(from, from + 10)
          const messagesAdded = page.map(({ id }) => ({ message: { id, threadId: id } }))
          const nextPageToken = from + 10 < added.length ? String(from + 10) : undefined
          return { historyId, history: [{ messagesAdded }], nextPageToken }
        }
        const { id, at } = inbox.find((entry) => pathname.endsWith(`/${entry.id}`))!
        const headers = [{ name: 'Subject', value: id }]
        return { id, threadId: id, internalDate: String(at), payload: { headers } }
      }
      return {
        ...calendarApi(account),
        get: async (_service, url, read) => read(answer(url))!,
        find: async (_service, url, read) => read(answer(url))
      }
    }
    const automation = (id: string, account?: string, filter = {}) => ({
      id,
      enabled: world.enabled,
      bot: { botId: id, runsIn: 'new', resultsTo: 'chat' } as const,
      on: [{ id: 'r', source: 'gmail', event: 'new_email', account, ...filter } as const]
    })
    const checker = new GoogleTriggerChecker({
      automations: () => [
        automation('named', 'a@x.com', namedRule),
        automation('default'),
        { ...automation('other', 'b@x.com'), enabled: true }
      ],
      bots: () => ['named', 'default', 'other'].map((id) => ({ id, google: true })),
      accounts: () => [world.usable ? 'a@x.com' : { unavailable: 'a@x.com' }, 'b@x.com'],
      defaultAccount: async () => ({ email: 'a@x.com' }),
      api,
      runForEvent: async (automationId, event) => {
        started.push(`${automationId} ${event.key.split(':')[2]}`)
      },
      readState: () => structuredClone(state),
      writeState: (next) => {
        state = structuredClone(next)
      },
      now: () => now,
      tickMs: 60_000
    })
    return {
      world,
      started,
      receive: (id: string, to: string) => mail.push({ id, to, at: (now += 1000) }),
      tick: () => {
        now += 60_000
        return checker.tick()
      }
    }
  }

  it('starts runs for mail that came before the account works again, once', async () => {
    const { world, started, receive, tick } = mailboxes()
    await tick()
    world.usable = false
    receive('a1', 'a@x.com')
    receive('b1', 'b@x.com')
    await tick()
    expect(started).toEqual(['other b1'])
    world.usable = true
    await tick()
    await tick()
    expect(started).toEqual(['other b1', 'named a1', 'default a1'])
  })

  it('starts nothing for mail from before a rule was turned back on', async () => {
    const { world, started, receive, tick } = mailboxes()
    await tick()
    Object.assign(world, { usable: false, enabled: false })
    receive('a1', 'a@x.com')
    await tick()
    world.enabled = true
    await tick()
    world.usable = true
    await tick()
    receive('a2', 'a@x.com')
    await tick()
    expect(started).toEqual(['named a2', 'default a2'])
  })

  it('starts on a match older than 60 other new mails, once, beside a rule that takes them all', async () => {
    const { started, receive, tick } = mailboxes({ subjectContains: 'outage' })
    await tick()
    receive('outage', 'a@x.com')
    for (let index = 0; index < 60; index++) {
      receive(`news${index}`, 'a@x.com')
    }
    await tick()
    await tick()
    expect(started.filter((run) => run.startsWith('named'))).toEqual(['named outage'])
    expect(started.filter((run) => run.startsWith('default'))).toHaveLength(50)
  })

  it('starts on the newest mail when Gmail splits the changes over many pages', async () => {
    const { started, receive, tick } = mailboxes({ subjectContains: 'outage' })
    await tick()
    for (let index = 0; index < 60; index++) {
      receive(`news${index}`, 'a@x.com')
    }
    receive('outage', 'a@x.com')
    await tick()
    await tick()
    expect(started.filter((run) => run.startsWith('named'))).toEqual(['named outage'])
  })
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
