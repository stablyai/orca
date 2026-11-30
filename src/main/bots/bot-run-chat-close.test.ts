import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotRunChatCloseAfter } from '../../shared/bots/bot-run-chat-close'
import {
  BotRunChatCloser,
  type BotRunChatCloseDeps,
  type BotRunChatState
} from './bot-run-chat-close'

const HOUR = 60 * 60 * 1000

function botOf(id: string, runChatsCloseAfter?: BotRunChatCloseAfter): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the closer reads only id and runChatsCloseAfter.
  return { id, ...(runChatsCloseAfter ? { runChatsCloseAfter } : {}) } as Bot
}

function closerWith(input: {
  bots: Bot[]
  chats: Record<string, Omit<BotRunChatState, 'inUse'>>
  busy?: string[]
  /** Owns an open item. */
  items?: string[]
  inUse?: string[]
  /** Owes a reply from the start, or (`late`) only once its close is being admitted. */
  asked?: string[]
  /** Targeted by an automation, which holds it. */
  targets?: string[]
  /** What happens to a chat between the sweep's checks and its close. */
  late?: Record<string, 'asked' | 'opened' | 'targeted' | 'owns-item'>
}) {
  let now = 0
  let file = ''
  let writes = 0
  let reads = 0
  const closed: string[] = []
  const owes = new Set(input.asked)
  const inUse = new Set(input.inUse)
  const targets = new Set(input.targets)
  const deps: BotRunChatCloseDeps = {
    path: () => 'list.jsonl',
    read: async () => file,
    append: async (_path, text) => {
      file += text
      writes += 1
    },
    write: async (_path, text) => {
      file = text
      writes += 1
    },
    now: () => now,
    bots: () => input.bots,
    hostDefault: () => '24h',
    ready: async () => {},
    chat: (_bot, sessionId, reopened) => {
      reads += 1
      const chat = input.chats[sessionId]
      // A chat in `inUse` stands for one with an open tab, which an agent's reopen doesn't count.
      return chat ? { ...chat, inUse: inUse.has(sessionId) && !reopened } : null
    },
    automationChats: () => new Set([...(input.busy?.slice(0, 1) ?? []), ...targets]),
    rootOf: (sessionId) => sessionId,
    wasRunChat: () => true,
    busy: async (_bot, sessionId, automationChats) =>
      automationChats.has(sessionId) || input.busy?.includes(sessionId)
        ? 'busy'
        : input.items?.includes(sessionId)
          ? 'item'
          : null,
    owesReply: (sessionId) => owes.has(sessionId),
    close: async (sessionId, admit, beforeRetire) => {
      const late = input.late?.[sessionId]
      if (late && late !== 'owns-item') {
        ;(late === 'asked' ? owes : late === 'targeted' ? targets : inUse).add(sessionId)
        if (late === 'targeted') {
          // Saving an automation publishes its edit, as the runtime's change notice does.
          closer.automationsChanged()
        }
      }
      if (!admit()) {
        return false
      }
      if (late === 'owns-item') {
        input.items?.push(sessionId)
        const retire = await beforeRetire()
        if (!retire?.()) {
          return false
        }
      }
      closed.push(sessionId)
      return true
    }
  }
  const closer = new BotRunChatCloser(deps)
  return {
    closer,
    owes,
    targets,
    /** A new launch reading the same list. */
    restart: () => new BotRunChatCloser(deps),
    closed,
    at: (ms: number) => {
      now = ms
    },
    writes: () => writes,
    reads: () => reads,
    lines: () => file.split('\n').filter(Boolean).length,
    parked: () => {
      const byChat = new Map<string, boolean>()
      for (const line of file.split('\n').filter(Boolean)) {
        const parsed = JSON.parse(line)
        byChat.set(String(parsed.sessionId), parsed.parked !== undefined)
      }
      return [...byChat].flatMap(([id, parked]) => (parked ? [id] : []))
    },
    // Replays the list as a restart reads it: the last line for a chat wins.
    tracked: () => {
      const byChat = new Map<string, boolean>()
      for (const line of file.split('\n').filter(Boolean)) {
        const parsed = JSON.parse(line)
        byChat.set(String(parsed.sessionId), parsed.removed !== true)
      }
      return [...byChat].flatMap(([id, kept]) => (kept ? [id] : []))
    }
  }
}

describe('BotRunChatCloser', () => {
  it('closes only idle, unkept chats past their window, and every kept due chat moves on', async () => {
    const bots = [botOf('follows'), botOf('week', '7d'), botOf('never', 'never')]
    const run = closerWith({
      bots,
      chats: {
        due: { lastActivityAt: 0, kept: false },
        renamed: { lastActivityAt: 26 * HOUR, kept: false },
        linked: { lastActivityAt: 0, kept: true },
        working: { lastActivityAt: 0, kept: false },
        weekly: { lastActivityAt: 0, kept: false },
        forever: { lastActivityAt: 0, kept: false },
        otherProfile: { lastActivityAt: 0, kept: false },
        inTab: { lastActivityAt: 0, kept: false },
        asked: { lastActivityAt: 0, kept: false },
        askedLate: { lastActivityAt: 0, kept: false },
        openedLate: { lastActivityAt: 0, kept: false },
        ownsItemLate: { lastActivityAt: 0, kept: false },
        targetedLate: { lastActivityAt: 0, kept: false }
      },
      busy: ['working'],
      inUse: ['inTab'],
      asked: ['asked'],
      items: [],
      late: {
        askedLate: 'asked',
        openedLate: 'opened',
        targetedLate: 'targeted',
        ownsItemLate: 'owns-item'
      }
    })
    for (const [bot, sessionId] of [
      [bots[0], 'due'],
      [bots[0], 'renamed'],
      [bots[0], 'linked'],
      [bots[0], 'working'],
      [bots[1], 'weekly'],
      [bots[2], 'forever'],
      [bots[0], 'gone'],
      [bots[0], 'inTab'],
      [bots[0], 'asked'],
      [bots[0], 'askedLate'],
      [bots[0], 'openedLate'],
      [bots[0], 'ownsItemLate'],
      [bots[0], 'targetedLate'],
      [botOf('elsewhere'), 'otherProfile']
    ] as const) {
      run.closer.arm(bot, sessionId)
    }
    run.at(25 * HOUR)
    await run.closer.sweep()
    const writes = run.writes()
    // Nothing kept is due again, so the timer doesn't refire into another sweep.
    await run.closer.sweep()
    // Only the chat with newer activity sets the timer: a held chat never wakes an idle Orca.
    const next = run.closer.nextSweepAt()
    run.closer.clear()

    expect(run.closed).toEqual(['due'])
    expect(run.tracked().sort()).toEqual([
      'asked',
      'askedLate',
      'inTab',
      'openedLate',
      'otherProfile',
      'ownsItemLate',
      'renamed',
      'targetedLate',
      'weekly',
      'working'
    ])
    expect(run.writes()).toBe(writes)
    expect(next).toBe(50 * HOUR)
  })

  it('keeps its list as long as its changes, not as long as every run ever armed', async () => {
    const bots = [botOf('follows'), botOf('other')]
    const run = closerWith({ bots, chats: {} })
    for (let index = 0; index < 3000; index += 1) {
      run.closer.arm(bots[0], `chat-${index % 5}`)
    }
    run.closer.arm(bots[1], 'kept')
    run.closer.forget('follows')
    await run.closer.sweep()
    run.closer.clear()

    expect(run.tracked().sort()).toEqual(['kept'])
    expect(run.lines()).toBeLessThanOrEqual(1001)
  })

  it('a parked chat sets no timer, and counts down again when what held it ends', async () => {
    const bots = [botOf('follows'), botOf('other')]
    const idle = { lastActivityAt: 0, kept: false }
    const items = ['item', 'elsewhere']
    const run = closerWith({
      bots,
      chats: { asked: idle, item: idle, elsewhere: idle, viewed: idle },
      asked: ['asked'],
      inUse: ['viewed'],
      items
    })
    run.closer.arm(bots[0], 'asked')
    run.closer.arm(bots[0], 'item')
    run.closer.arm(bots[1], 'elsewhere')
    run.closer.arm(bots[0], 'viewed')
    run.at(25 * HOUR)
    await run.closer.sweep()
    const parkedTimer = run.closer.nextSweepAt()

    // Its answer came back, so its turn ended; another bot's item change wakes only that bot's.
    run.owes.delete('asked')
    run.at(30 * HOUR)
    run.closer.wake(['asked'])
    await run.closer.sweep()
    const afterTurn = run.parked()
    // A notice about an item that remains open should not start a timer.
    run.closer.itemsChanged(['follows'])
    await run.closer.sweep()
    expect(run.parked().sort()).toEqual(['elsewhere', 'item', 'viewed'])
    items.splice(0, 1)
    run.closer.itemsChanged(['follows'])
    await run.closer.sweep()
    const wokenTimer = run.closer.nextSweepAt()
    const stillParked = run.parked()
    // Parked chats already checked are not read again by a later sweep.
    run.at(50 * HOUR)
    const reads = run.reads()
    await run.closer.sweep()
    const rereads = run.reads() - reads
    run.closer.clear()
    // A new launch checks each parked chat once, then waits for its wake.
    const relaunch = run.restart()
    const beforeLaunch = run.reads()
    await relaunch.sweep()
    const launchReads = run.reads() - beforeLaunch
    await relaunch.sweep()
    const secondReads = run.reads() - beforeLaunch - launchReads
    const afterCheck = relaunch.nextSweepAt()
    relaunch.clear()

    expect(parkedTimer).toBeUndefined()
    expect(wokenTimer).toBe(54 * HOUR)
    expect(afterTurn.sort()).toEqual(['elsewhere', 'item', 'viewed'])
    expect(stillParked.sort()).toEqual(['elsewhere', 'viewed'])
    expect(rereads).toBe(0)
    expect(run.closed).toEqual([])
    expect(launchReads).toBe(2)
    expect(secondReads).toBe(0)
    expect(afterCheck).toBe(54 * HOUR)
  })

  it('gives each nearby chat its full close window', async () => {
    const bots = [botOf('follows')]
    const idle = { lastActivityAt: 0, kept: false }
    const run = closerWith({ bots, chats: { first: idle, next: idle } })
    const gap = 9 * 60_000
    run.closer.arm(bots[0], 'first')
    run.at(gap)
    run.closer.arm(bots[0], 'next')
    run.at(24 * HOUR)
    await run.closer.sweep()
    expect(run.closed).toEqual(['first'])
    expect(run.closer.nextSweepAt()).toBe(24 * HOUR + gap)
    run.at(24 * HOUR + gap)
    await run.closer.sweep()
    run.closer.clear()
    expect(run.closed).toEqual(['first', 'next'])
  })

  it('a chat an automation stops targeting counts down again', async () => {
    const bots = [botOf('follows')]
    const run = closerWith({
      bots,
      chats: { target: { lastActivityAt: 0, kept: false } },
      targets: ['target']
    })
    run.closer.arm(bots[0], 'target')
    run.at(25 * HOUR)
    await run.closer.sweep()
    const held = run.closer.nextSweepAt()
    run.targets.delete('target')
    run.at(30 * HOUR)
    run.closer.automationsChanged()
    await run.closer.sweep()
    const released = run.closer.nextSweepAt()
    run.at(54 * HOUR)
    await run.closer.sweep()
    run.closer.clear()

    expect(held).toBeUndefined()
    expect(released).toBe(54 * HOUR)
    expect(run.closed).toEqual(['target'])
  })

  it("an agent's reopen tracks a run chat again from its next turn, despite the tab it opened", async () => {
    const bots = [botOf('follows')]
    const run = closerWith({
      bots,
      chats: { reopened: { lastActivityAt: 0, kept: false } },
      inUse: ['reopened']
    })
    run.closer.reopened(bots[0], 'reopened')
    await run.closer.sweep()
    const beforeTurn = run.closer.nextSweepAt()
    run.at(HOUR)
    run.closer.wake(['reopened'])
    await run.closer.sweep()
    const afterTurn = run.closer.nextSweepAt()
    run.at(26 * HOUR)
    await run.closer.sweep()
    run.closer.clear()

    expect(beforeTurn).toBeUndefined()
    expect(afterTurn).toBe(25 * HOUR)
    expect(run.closed).toEqual(['reopened'])
  })
})
