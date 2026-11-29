import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionContextUsage } from '../../shared/agent-session/conversation-context/agent-session-context-usage'
import { createBotMemorySaveLedger, type BotMemorySaveLedgerFile } from './bot-memory-save-ledger'
import {
  botMemorySaveChatBot,
  createBotMemorySaveWatch,
  type BotMemorySaveWatchDeps
} from './bot-memory-save-watch'

const report = (usedTokens: number, windowTokens = 200_000): AgentSessionContextUsage => ({
  used: {
    kind: 'report',
    model: 'm',
    usedTokens,
    windowTokens,
    percentage: Math.round((usedTokens / windowTokens) * 100),
    categories: [],
    capturedAt: 1
  }
})

function memoryFile(
  initial: string | null = null
): BotMemorySaveLedgerFile & { text: string | null } {
  const file = {
    text: initial,
    load: async () => file.text,
    save: async (text: string) => {
      file.text = text
    }
  }
  return file
}

/** Fake second looks: each one waits here until it runs or its cancel drops it. */
function looks() {
  const waiting: (() => void)[] = []
  const later = (check: () => void) => {
    waiting.push(check)
    return () => {
      const at = waiting.indexOf(check)
      if (at !== -1) {
        waiting.splice(at, 1)
      }
    }
  }
  return { waiting, later }
}

function setup(overrides: Partial<BotMemorySaveWatchDeps> = {}, file = memoryFile()) {
  let usage = report(0)
  let idle = true
  const events: string[] = []
  const send = vi.fn(
    async (_botId: string, _sessionId: string, _memorySave: unknown): Promise<'admitted'> => {
      events.push(`send:${file.text}`)
      return 'admitted'
    }
  )
  const deps: BotMemorySaveWatchDeps = {
    ledger: createBotMemorySaveLedger(file),
    ownChatBot: (sessionId) => (sessionId === 'home' ? 'bot-1' : null),
    contextUsage: async () => usage,
    idle: async () => idle,
    send,
    ...overrides
  }
  const watch = createBotMemorySaveWatch(deps)
  return {
    watch,
    send,
    events,
    file,
    setUsage: (next: AgentSessionContextUsage) => (usage = next),
    setIdle: (next: boolean) => (idle = next)
  }
}

describe('bot memory save watch', () => {
  it('starts one save at the threshold, with the ring reading, and not again in that window', async () => {
    const t = setup()
    t.setUsage(report(149_000))
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).not.toHaveBeenCalled()

    t.setUsage(report(150_000))
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).toHaveBeenCalledTimes(1)
    expect(t.send).toHaveBeenCalledWith('bot-1', 'home', { percent: 75, estimated: false }, 'turn')

    // The save's own turn end and later turns in the same window start nothing.
    for (const used of [155_000, 180_000, 140_000]) {
      t.setUsage(report(used))
      await t.watch.turnEnded('home', true, 'turn')
    }
    expect(t.send).toHaveBeenCalledTimes(1)
  })

  it('re-arms only after a measured drop to rearmAt, then saves once more', async () => {
    const t = setup()
    t.setUsage(report(160_000))
    await t.watch.turnEnded('home', true, 'turn')
    t.setUsage(report(30_000))
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).toHaveBeenCalledTimes(1)
    t.setUsage(report(151_000))
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).toHaveBeenCalledTimes(2)
  })

  it('records the attempt on disk before it sends, so a restart never saves twice', async () => {
    const file = memoryFile()
    const first = setup({}, file)
    first.setUsage(report(170_000))
    await first.watch.turnEnded('home', true, 'turn')
    expect(first.events).toEqual([`send:${JSON.stringify({ home: JSON.parse(file.text!).home })}`])
    expect(JSON.parse(file.text!).home.armed).toBe(false)

    // A new process with the same file: still the same window.
    const restarted = setup({}, file)
    restarted.setUsage(report(175_000))
    await restarted.watch.turnEnded('home', true, 'turn')
    expect(restarted.send).not.toHaveBeenCalled()
  })

  it('keeps the window used when the send fails, since it may have landed (ambiguous control)', async () => {
    const t = setup({
      send: vi.fn(async () => {
        throw new Error('refused')
      })
    })
    t.setUsage(report(170_000))
    await t.watch.turnEnded('home', true, 'turn')
    expect(JSON.parse(t.file.text!).home.armed).toBe(false)
  })

  it('waits while the chat is busy and saves at the next idle turn end', async () => {
    const t = setup({ later: () => () => {} })
    t.setUsage(report(170_000))
    t.setIdle(false)
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).not.toHaveBeenCalled()
    // Busy never uses the window.
    expect(t.file.text).toBeNull()
    t.setIdle(true)
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).toHaveBeenCalledTimes(1)
  })

  it('looks again a bounded number of times when a due save finds the chat busy', async () => {
    const { waiting: checks, later } = looks()
    const t = setup({ later })
    t.setUsage(report(170_000))
    t.setIdle(false)
    await t.watch.turnEnded('home', true, 'turn')
    expect(checks).toHaveLength(1)
    checks.shift()!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(checks).toHaveLength(1)
    // Settled now: the second look starts the save, once.
    t.setIdle(true)
    checks.shift()!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(t.send).toHaveBeenCalledTimes(1)
    expect(checks).toHaveLength(0)
  })

  it('stops looking after the bounded rechecks', async () => {
    const { waiting: checks, later } = looks()
    const t = setup({ later })
    t.setUsage(report(170_000))
    t.setIdle(false)
    await t.watch.turnEnded('home', true, 'turn')
    for (let i = 0; i < 5 && checks.length > 0; i++) {
      checks.shift()!()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(checks).toHaveLength(0)
    expect(t.send).not.toHaveBeenCalled()
  })

  it('starts no save after a stopped, failed or cut turn, but still re-arms on its reading', async () => {
    const t = setup({ later: () => () => {} })
    t.setUsage(report(170_000))
    await t.watch.turnEnded('home', false, 'turn')
    expect(t.send).not.toHaveBeenCalled()
    // Refused: the window was not used, and nothing was written.
    expect(t.file.text).toBeNull()

    // A later successful turn end saves; then a failed turn after compaction re-arms it.
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).toHaveBeenCalledTimes(1)
    t.setUsage(report(20_000))
    await t.watch.turnEnded('home', false, 'turn')
    expect(JSON.parse(t.file.text!).home.armed).toBe(true)
    expect(t.send).toHaveBeenCalledTimes(1)
  })

  it('keeps one second look per chat however many busy turn ends arrive', async () => {
    const { waiting: checks, later } = looks()
    const t = setup({ later })
    t.setUsage(report(170_000))
    t.setIdle(false)
    for (let i = 0; i < 3; i++) {
      await t.watch.turnEnded('home', true, 'turn')
    }
    expect(checks).toHaveLength(1)
    t.setIdle(true)
    checks.shift()!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(t.send).toHaveBeenCalledTimes(1)
  })

  it('a newer turn end replaces a pending second look, so one timer waits per chat', async () => {
    const { waiting: checks, later } = looks()
    const t = setup({ later })
    t.setUsage(report(170_000))
    t.setIdle(false)
    await t.watch.turnEnded('home', true, 'turn')
    expect(checks).toHaveLength(1)
    // The chat's next turn was stopped: the earlier look is cancelled, and none replaces it.
    await t.watch.turnEnded('home', false, 'turn')
    expect(checks).toHaveLength(0)
    t.setIdle(true)
    for (const check of checks.splice(0)) {
      check()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(t.send).not.toHaveBeenCalled()
    expect(checks).toHaveLength(0)
  })

  it('never saves for a chat that is not a bot’s own, or with nothing measured', async () => {
    const t = setup()
    t.setUsage(report(190_000))
    await t.watch.turnEnded('worker', true, 'turn')
    t.setUsage({})
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).not.toHaveBeenCalled()
  })

  it('starts nothing while the ledger is unreadable', async () => {
    const t = setup({}, memoryFile('not json'))
    t.setUsage(report(190_000))
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).not.toHaveBeenCalled()
  })

  it('decides one turn end at a time per chat', async () => {
    const t = setup()
    t.setUsage(report(190_000))
    await Promise.all([
      t.watch.turnEnded('home', true, 'turn'),
      t.watch.turnEnded('home', true, 'turn')
    ])
    expect(t.send).toHaveBeenCalledTimes(1)
  })

  it('stores no number when the ring would show none', async () => {
    const t = setup()
    t.setUsage({
      used: {
        kind: 'estimate',
        usage: {
          inputTokens: 160_000,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          outputTokens: 0
        },
        capturedAt: 1
      }
    })
    await t.watch.turnEnded('home', true, 'turn')
    expect(t.send).toHaveBeenCalledWith('bot-1', 'home', {}, 'turn')
  })
})

/** Holds `run`'s first call until `release`; later calls go straight through. */
function holdFirst<A extends unknown[], R>(run: (...args: A) => Promise<R>) {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  let first = true
  const fn = async (...args: A): Promise<R> => {
    if (first) {
      first = false
      await held
    }
    return run(...args)
  }
  return { fn, release: () => release() }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('an older decision suspended in a wait while a newer turn ends', () => {
  type Held = 'context read' | 'ledger read' | 'idle read'
  /** Two busy, due turn ends in a row, the first held in `held` until the second has ended. */
  async function overlapping(held: Held) {
    const { waiting: checks, later } = looks()
    let idle = false
    const context = holdFirst(async () => report(170_000))
    const ledger = createBotMemorySaveLedger(memoryFile())
    const read = holdFirst(ledger.read)
    const idleRead = holdFirst(async () => idle)
    const t = setup({
      later,
      contextUsage: held === 'context read' ? context.fn : async () => report(170_000),
      ledger: held === 'ledger read' ? { read: read.fn, write: ledger.write } : ledger,
      idle: held === 'idle read' ? idleRead.fn : async () => idle
    })
    const first = t.watch.turnEnded('home', true, 'turn')
    await settle()
    const second = t.watch.turnEnded('home', true, 'turn')
    ;({ 'context read': context, 'ledger read': read, 'idle read': idleRead })[held].release()
    await Promise.all([first, second])
    return { t, checks, setIdle: (next: boolean) => (idle = next) }
  }

  it.each<Held>(['context read', 'ledger read', 'idle read'])(
    'arms no look for the older turn end held in its %s; the newer one keeps the only look',
    async (held) => {
      const { checks } = await overlapping(held)
      expect(checks).toHaveLength(1)
    }
  )

  it.each<Held>(['context read', 'ledger read', 'idle read'])(
    'never loses the newer look to the older one (held in its %s): the chat saves once it is idle',
    async (held) => {
      const { t, checks, setIdle } = await overlapping(held)
      setIdle(true)
      for (let i = 0; i < 10 && checks.length > 0; i++) {
        checks.shift()!()
        await settle()
      }
      expect(t.send).toHaveBeenCalledTimes(1)
      expect(checks).toHaveLength(0)
    }
  )
})

describe('the save reservation written just before the send', () => {
  /** A ledger whose save reservation (the disarming write) waits until `release`. */
  function heldReservation(file: ReturnType<typeof memoryFile>) {
    const ledger = createBotMemorySaveLedger(file)
    let release!: () => void
    let reached!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const writing = new Promise<void>((resolve) => (reached = resolve))
    let holding = true
    const write: typeof ledger.write = async (sessionId, state) => {
      if (holding && !state.armed) {
        holding = false
        reached()
        await held
      }
      return ledger.write(sessionId, state)
    }
    return { ledger: { read: ledger.read, write }, release: () => release(), writing }
  }

  it('sends nothing when a newer failed, Stopped or cut turn end lands during the write, and frees the window', async () => {
    const file = memoryFile()
    const reservation = heldReservation(file)
    const t = setup({ ledger: reservation.ledger }, file)
    t.setUsage(report(170_000))
    const first = t.watch.turnEnded('home', true, 'turn')
    await reservation.writing
    // The hook reports a failed turn, a Stop and a usage-limit cut alike: not a success.
    const second = t.watch.turnEnded('home', false, 'turn')
    reservation.release()
    await Promise.all([first, second])
    expect(t.send).not.toHaveBeenCalled()
    // The unused reservation is undone: the window is still open.
    expect(JSON.parse(file.text!).home.armed).toBe(true)
  })

  it('leaves the save to a newer successful turn end that lands during the write, once', async () => {
    const file = memoryFile()
    const reservation = heldReservation(file)
    const t = setup({ ledger: reservation.ledger }, file)
    t.setUsage(report(170_000))
    const first = t.watch.turnEnded('home', true, 'turn-1')
    await reservation.writing
    t.setUsage(report(180_000))
    const second = t.watch.turnEnded('home', true, 'turn-2')
    reservation.release()
    await Promise.all([first, second])
    expect(t.send).toHaveBeenCalledTimes(1)
    // The newer decision's reading, and its own turn as the writer's precondition.
    expect(t.send).toHaveBeenCalledWith(
      'bot-1',
      'home',
      expect.objectContaining({ percent: 90 }),
      'turn-2'
    )
    expect(JSON.parse(file.text!).home.armed).toBe(false)
  })

  it('sends once for its own turn end when nothing newer lands during the write (control)', async () => {
    const file = memoryFile()
    const reservation = heldReservation(file)
    const t = setup({ ledger: reservation.ledger }, file)
    t.setUsage(report(170_000))
    const first = t.watch.turnEnded('home', true, 'turn')
    await reservation.writing
    reservation.release()
    await first
    expect(t.send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(file.text!).home.armed).toBe(false)
  })

  it('frees the window after a refused send, which proves nothing was sent (control)', async () => {
    const send = vi.fn(async () => 'refused' as const)
    const t = setup({ send })
    t.setUsage(report(170_000))
    await t.watch.turnEnded('home', true, 'turn')
    expect(send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(t.file.text!).home.armed).toBe(true)
  })
})

describe('which chats save memory', () => {
  const bot = { id: 'bot-1', chatSessionId: 'home' }
  const chat = (
    sessionId: string,
    over: { paused?: boolean; connector?: boolean; ownChat?: boolean } = {}
  ) =>
    botMemorySaveChatBot({
      bot: { ...bot, ...(over.paused ? { paused: true } : {}) },
      sessionId,
      answersConnector: () => over.connector === true,
      ownChat: () => over.ownChat ?? true
    })

  it('saves for the Home chat and for a chat answering a connector conversation', () => {
    expect(chat('home')).toBe('bot-1')
    expect(chat('slack-thread', { connector: true })).toBe('bot-1')
  })

  it('never saves for a run of its own in the bot folder, a worker, or a paused bot', () => {
    // An automation's dedicated run conversation: in the bot's folder, neither Home nor linked.
    expect(chat('automation-run')).toBeNull()
    expect(chat('home', { ownChat: false })).toBeNull()
    expect(chat('home', { paused: true })).toBeNull()
  })
})
