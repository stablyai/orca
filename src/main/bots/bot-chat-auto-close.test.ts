import { describe, expect, it } from 'vitest'
import { BotChatAutoClose, type BotChatHostFacts } from './bot-chat-auto-close'
import { BotChatAutoCloseMarks } from './bot-chat-auto-close-marks'

const START = 1_000_000
const TWO_MIN = 120_000
const KEY = 'bot-1\u0000chat-1'

function quietFacts(): BotChatHostFacts {
  return {
    chat: { origin: 'side', live: 'idle', runningTotal: 0, closed: false },
    room: false,
    items: { total: 2, open: 0, lastClosedAt: 900_000, closeSum: 1_700_000 },
    waits: 0,
    failedTurn: false,
    queuedMail: 0,
    desktopSaysUnread: false
  }
}

/** A marks file where a window has already shown chat-1, so its last reply reads as seen. */
function seenFile(): { text: string | null } {
  return {
    text: JSON.stringify({ kept: {}, closed: {}, replyEnded: {}, seen: { [KEY]: START - 1 } })
  }
}

type HostOptions = {
  /** Runs inside the close, before its lane asks whether it may go ahead. */
  duringClose?: () => void
  /** The host's own close refuses or fails. */
  closeFails?: boolean
  writeFails?: boolean
}

/** Runs once, inside the next read of the chat's facts. */
const duringRead: { next: (() => void) | null } = { next: null }

/** One host: a clock, its timers, the chat's facts and a marks file that outlives a restart. */
function makeHost(file: { text: string | null } = seenFile(), options: HostOptions = {}) {
  let now = START
  let timers: { at: number; run: () => void; id: number }[] = []
  let nextId = 0
  const facts: { current: BotChatHostFacts | null } = { current: quietFacts() }
  const closes: string[] = []
  const reopens: string[] = []
  const marks = new BotChatAutoCloseMarks(
    {
      read: async () => file.text,
      write: async (text) => {
        if (options.writeFails) {
          throw new Error('disk full')
        }
        file.text = text
      }
    },
    () => now
  )
  const autoClose = new BotChatAutoClose({
    now: () => now,
    setTimer: (run, ms) => {
      const id = nextId++
      timers.push({ at: now + ms, run, id })
      return id
    },
    clearTimer: (id) => {
      timers = timers.filter((timer) => timer.id !== id)
    },
    facts: async () => {
      const run = duringRead.next
      duringRead.next = null
      run?.()
      return facts.current
    },
    botFacts: async () =>
      facts.current ? new Map([['chat-1', facts.current]]) : new Map<string, BotChatHostFacts>(),
    botIds: () => ['bot-1'],
    close: async (_botId, chatId, by, admit) => {
      options.duringClose?.()
      await Promise.resolve()
      if (options.closeFails || !admit()) {
        return false
      }
      closes.push(`${chatId}:${by}`)
      if (facts.current) {
        facts.current = { ...facts.current, chat: { ...facts.current.chat, closed: true } }
      }
      return true
    },
    reopen: async (_botId, chatId) => {
      reopens.push(chatId)
      if (facts.current) {
        facts.current = { ...facts.current, chat: { ...facts.current.chat, closed: false } }
      }
    },
    marks,
    changed: () => undefined
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const advance = async (ms: number) => {
    const until = now + ms
    for (;;) {
      const due = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0]
      if (!due) {
        break
      }
      timers = timers.filter((timer) => timer !== due)
      now = due.at
      due.run()
      await settle()
      await settle()
    }
    now = until
    await settle()
    await settle()
  }
  /** A change notice, then the coalescing wait, then the read. */
  const notice = async (kinds: string[]) => {
    autoClose.changesNoticed({ botIds: ['bot-1'], kinds })
    await advance(500)
  }
  return { autoClose, facts, closes, reopens, advance, notice, file, marks }
}

describe('BotChatAutoClose', () => {
  it('closes a quiet side chat whose items are all closed once its countdown runs out', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({
      phase: 'counting',
      closesAt: START + TWO_MIN
    })
    await host.advance(TWO_MIN - 5_000)
    expect(host.closes).toEqual([])
    await host.advance(5_000)
    expect(host.closes).toEqual(['chat-1:orca'])
    expect(host.autoClose.view('bot-1', 'chat-1')).toBeNull()
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBe(START + TWO_MIN)
  })

  it.each([
    ['Home Chat', { chat: { origin: 'home', live: 'idle', runningTotal: 0, closed: false } }],
    [
      'a Slack thread chat',
      { chat: { origin: 'slack', live: 'idle', runningTotal: 0, closed: false } }
    ],
    ['a group room session', { room: true }],
    [
      'a chat that never had items',
      { items: { total: 0, open: 0, lastClosedAt: null, closeSum: 0 } }
    ],
    [
      'a chat with an open item',
      { items: { total: 2, open: 1, lastClosedAt: 900_000, closeSum: 900_000 } }
    ],
    [
      'a chat with a live worker',
      { chat: { origin: 'side', live: 'idle', runningTotal: 1, closed: false } }
    ],
    [
      'a replying chat',
      { chat: { origin: 'side', live: 'replying', runningTotal: 0, closed: false } }
    ],
    ['a chat with a pending wait', { waits: 1 }],
    ['a chat whose last turn failed or could not be read', { failedTurn: true }],
    ['a chat with unread mail in any of its mailboxes', { queuedMail: 1 }],
    ['a chat whose reply the desktop Agents list shows unread', { desktopSaysUnread: true }]
  ] as const)('never counts down for %s', async (_name, change) => {
    const host = makeHost()
    host.facts.current = { ...quietFacts(), ...change }
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN * 3)
    expect(host.autoClose.view('bot-1', 'chat-1')).toBeNull()
    expect(host.closes).toEqual([])
  })

  it('re-reads the chat when the countdown ends and stays open if work came back', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    host.facts.current = {
      ...quietFacts(),
      items: { total: 3, open: 1, lastClosedAt: 900_000, closeSum: 1_700_000 }
    }
    await host.advance(TWO_MIN)
    expect(host.closes).toEqual([])
    expect(host.autoClose.view('bot-1', 'chat-1')).toBeNull()
  })

  it('stops counting when a message reaches the chat', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.autoClose.turnStarted('bot-1', 'chat-1')
    await host.advance(TWO_MIN * 2)
    expect(host.closes).toEqual([])
  })

  it('keeps the chat open when a message lands while its close is under way', async () => {
    let host: ReturnType<typeof makeHost> | null = null
    host = makeHost(seenFile(), {
      duringClose: () => void host?.autoClose.turnStarted('bot-1', 'chat-1')
    })
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN)
    expect(host.closes).toEqual([])
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBeNull()
  })

  it('keeps the chat open when a message lands during the countdown’s last read', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN - 1_000)
    duringRead.next = () => void host.autoClose.turnStarted('bot-1', 'chat-1')
    await host.advance(1_000)
    expect(host.closes).toEqual([])
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBeNull()
  })

  it('keeps the chat open when a desktop starts holding it while its close is under way', async () => {
    let host: ReturnType<typeof makeHost> | null = null
    host = makeHost(seenFile(), {
      duringClose: () => void host?.autoClose.hold('bot-1', 'chat-1', 'window-a', true)
    })
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN)
    expect(host.closes).toEqual([])
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBeNull()
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({ phase: 'held' })
  })

  it('records no close when the host refuses or fails it, and counts down again', async () => {
    const host = makeHost(seenFile(), { closeFails: true })
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN)
    await host.marks.flushed()
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBeNull()
    expect(host.file.text).not.toContain('"closed":{"bot-1')
    expect(host.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')
  })

  it('ends the countdown when the chat can no longer be read, rather than show a deadline that never comes', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    host.facts.current = null
    await host.advance(TWO_MIN)
    expect(host.closes).toEqual([])
    expect(host.autoClose.view('bot-1', 'chat-1')).toBeNull()
  })

  it('starts counting when an item is canceled outside the chat, or its last worker or wait ends', async () => {
    const host = makeHost()
    host.facts.current = {
      ...quietFacts(),
      items: { total: 1, open: 1, lastClosedAt: null, closeSum: 0 }
    }
    await host.autoClose.evaluate('bot-1', 'chat-1')
    expect(host.autoClose.view('bot-1', 'chat-1')).toBeNull()
    host.facts.current = quietFacts()
    await host.notice(['settings'])
    expect(host.autoClose.view('bot-1', 'chat-1')).toBeNull()
    await host.notice(['items'])
    expect(host.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')

    const workers = makeHost()
    workers.facts.current = {
      ...quietFacts(),
      chat: { origin: 'side', live: 'idle', runningTotal: 1, closed: false }
    }
    await workers.autoClose.evaluate('bot-1', 'chat-1')
    workers.facts.current = quietFacts()
    await workers.notice(['workers'])
    expect(workers.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')
  })

  it('keeps a chat open until a window shows its last reply', async () => {
    const host = makeHost()
    host.autoClose.turnEnded('bot-1', 'chat-1')
    await host.advance(5_000)
    expect(host.autoClose.view('bot-1', 'chat-1')).toBeNull()
    await host.advance(TWO_MIN * 2)
    expect(host.closes).toEqual([])

    await host.autoClose.shown('bot-1', 'chat-1')
    expect(host.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')
  })

  it('keeps a chat no window has shown open, as its reader is unknown', async () => {
    const host = makeHost({ text: null })
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN * 2)
    expect(host.autoClose.view('bot-1', 'chat-1')).toBeNull()
    expect(host.closes).toEqual([])
  })

  it('pauses every countdown while an older desktop that never holds is connected', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    host.autoClose.clientConnected('new-desktop', [
      'agent-session.structured.v1',
      'bots.chat-auto-close-holds.v1'
    ])
    host.autoClose.clientConnected('cli', [])
    expect(host.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')

    host.autoClose.clientConnected('old-desktop', ['agent-session.structured.v1'])
    await host.advance(0)
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({ phase: 'held' })
    await host.advance(TWO_MIN * 2)
    expect(host.closes).toEqual([])

    host.autoClose.clientDisconnected('old-desktop')
    await host.advance(0)
    expect(host.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')
  })

  it('pauses while a desktop holds the chat and starts over from the full time after', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(60_000)
    await host.autoClose.hold('bot-1', 'chat-1', 'window-a', true)
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({ phase: 'held' })
    await host.advance(20_000)
    await host.autoClose.hold('bot-1', 'chat-1', 'window-a', false)
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({
      phase: 'counting',
      closesAt: START + 80_000 + TWO_MIN
    })
  })

  it('never closes a chat a desktop keeps holding, and resumes once the holds lapse', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.autoClose.hold('bot-1', 'chat-1', 'window-a', true)
    for (let renew = 0; renew < 20; renew++) {
      await host.advance(10_000)
      await host.autoClose.hold('bot-1', 'chat-1', 'window-a', true)
    }
    expect(host.closes).toEqual([])
    await host.advance(30_000)
    expect(host.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')
  })

  it('keeps only the newest holders of a chat, so a flood of holders cannot pin it', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    for (let holder = 0; holder <= 16; holder++) {
      await host.autoClose.hold('bot-1', 'chat-1', `window-${holder}`, true)
    }
    for (let holder = 1; holder <= 16; holder++) {
      await host.autoClose.hold('bot-1', 'chat-1', `window-${holder}`, false)
    }
    expect(host.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')
  })

  it('shows one deadline to every device, and a hold or Keep open from one applies to all', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.autoClose.hold('bot-1', 'chat-1', 'window-b', false)
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({
      phase: 'counting',
      closesAt: START + TWO_MIN
    })
    await host.autoClose.hold('bot-1', 'chat-1', 'window-a', true)
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({ phase: 'held' })
    await host.autoClose.keepOpen('bot-1', 'chat-1')
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({ phase: 'kept' })
  })

  it('shows no keep that could not be saved', async () => {
    const host = makeHost(seenFile(), { writeFails: true })
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.autoClose.keepOpen('bot-1', 'chat-1')
    expect(host.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')
  })

  it('keeps a chat open across a restart until its items change', async () => {
    const first = makeHost()
    await first.autoClose.evaluate('bot-1', 'chat-1')
    await first.autoClose.keepOpen('bot-1', 'chat-1')
    first.autoClose.dispose()
    await first.marks.flushed()

    const relaunched = makeHost(first.file)
    await relaunched.autoClose.boot()
    await relaunched.advance(TWO_MIN * 2)
    expect(relaunched.autoClose.view('bot-1', 'chat-1')).toEqual({ phase: 'kept' })
    expect(relaunched.closes).toEqual([])

    relaunched.facts.current = {
      ...quietFacts(),
      items: { total: 3, open: 0, lastClosedAt: 950_000, closeSum: 2_650_000 }
    }
    await relaunched.notice(['items'])
    expect(relaunched.autoClose.view('bot-1', 'chat-1')?.phase).toBe('counting')
  })

  it('starts a fresh countdown after a restart mid-countdown, never closing at boot', async () => {
    const first = makeHost()
    await first.autoClose.evaluate('bot-1', 'chat-1')
    await first.advance(TWO_MIN - 1_000)
    first.autoClose.dispose()
    await first.marks.flushed()

    const relaunched = makeHost(first.file)
    await relaunched.autoClose.boot()
    expect(relaunched.closes).toEqual([])
    expect(relaunched.autoClose.view('bot-1', 'chat-1')).toEqual({
      phase: 'counting',
      closesAt: START + TWO_MIN
    })
  })

  it('reopens the same chat kept open, so it stays open past the deadline and across a restart', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN)
    expect(host.closes).toEqual(['chat-1:orca'])

    await host.autoClose.reopen('bot-1', 'chat-1')
    expect(host.reopens).toEqual(['chat-1'])
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBeNull()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN * 2)
    expect(host.closes).toEqual(['chat-1:orca'])
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({ phase: 'kept' })

    await host.marks.flushed()
    const relaunched = makeHost(host.file)
    await relaunched.autoClose.boot()
    await relaunched.advance(TWO_MIN * 2)
    expect(relaunched.closes).toEqual([])
  })

  it('keeps a chat reopened while its items could not be read open for the items it reads next', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN)
    host.facts.current = null
    await host.autoClose.reopen('bot-1', 'chat-1')
    host.facts.current = quietFacts()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN * 2)
    expect(host.closes).toEqual(['chat-1:orca'])
    expect(host.autoClose.view('bot-1', 'chat-1')).toEqual({ phase: 'kept' })
  })

  it('leaves a chat Orca did not close alone on Reopen', async () => {
    const host = makeHost()
    await host.autoClose.reopen('bot-1', 'chat-1')
    expect(host.reopens).toEqual([])
  })

  it('reopens a chat Orca closed when a message reaches it from any device', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN)
    await host.autoClose.turnStarted('bot-1', 'chat-1')
    expect(host.reopens).toEqual(['chat-1'])
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBeNull()
  })

  it('reopens a chat Orca closed when mail reaches it, so the mail is read', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN)
    await host.autoClose.mailArrived('bot-1', 'chat-1')
    expect(host.reopens).toEqual(['chat-1'])
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBeNull()
  })

  it('keeps the chat open when mail reaches it while its close is under way', async () => {
    let host: ReturnType<typeof makeHost> | null = null
    host = makeHost(seenFile(), {
      duringClose: () => void host?.autoClose.mailArrived('bot-1', 'chat-1')
    })
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.advance(TWO_MIN)
    expect(host.closes).toEqual([])
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBeNull()
  })

  it('closes at once on Close now, as the owner’s close', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.autoClose.closeNow('bot-1', 'chat-1')
    expect(host.closes).toEqual(['chat-1:owner'])
    expect(host.autoClose.autoClosedAt('bot-1', 'chat-1')).toBeNull()
  })

  it('refuses Close now while another window holds the chat, but not for the pressing window’s own hold', async () => {
    const host = makeHost()
    await host.autoClose.evaluate('bot-1', 'chat-1')
    await host.autoClose.hold('bot-1', 'chat-1', 'window-a', true)
    await host.autoClose.hold('bot-1', 'chat-1', 'window-b', true)
    await host.autoClose.closeNow('bot-1', 'chat-1', 'window-a')
    expect(host.closes).toEqual([])

    await host.autoClose.hold('bot-1', 'chat-1', 'window-b', false)
    await host.autoClose.closeNow('bot-1', 'chat-1', 'window-a')
    expect(host.closes).toEqual(['chat-1:owner'])
  })
})
