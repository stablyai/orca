import { describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import type { BotItemLinkView } from '../../shared/bots/bot-items'
import { botActiveWorkSection } from './bot-active-work'
import {
  botIdleItemsNote,
  botIdleItemsNow,
  botTurnIdleItems,
  IDLE_WAITING_CHECK_MS
} from './bot-idle-items-note'
import { botNeedsYouInChatNote } from './bot-unanswered-question-note'
import { createBotIdleItemChatRouter } from './bot-idle-item-chat'
import { BOT_ORCA_CLI } from './bot-preamble'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'

const worker = (state: 'working' | 'unknown' | 'completed'): BotItemLinkView => ({
  kind: 'dispatch',
  ref: `ctx_${state}`,
  latest: null,
  title: 'Fix it',
  state,
  host: null,
  startedAt: 0,
  settledAt: null,
  report: null,
  pr: null
})

describe('an In progress item nothing runs for', () => {
  it('is idle with no live worker and no active wait, and not with either', () => {
    const items = [
      makeTestBotItem(1),
      makeTestBotItem(2, { links: [worker('completed')] }),
      makeTestBotItem(3, {
        links: [{ kind: 'automation', ref: 'a1', name: 'CI', active: false }]
      }),
      makeTestBotItem(4, { links: [worker('unknown')] }),
      makeTestBotItem(5, { links: [{ kind: 'automation', ref: 'a2', name: 'CI', active: true }] })
    ]
    const section = botActiveWorkSection(items, [])
    expect(section.idle?.map((item) => item.number)).toEqual([1, 2, 3])
    expect(section.text).not.toContain('nothing is running')
  })

  it('prompts the live owner or Home once while work stays visible across chats', () => {
    const memo = new Map<string, Map<number, string>>()
    const owner = { id: 'rail-chat', kind: 'thread', title: 'Rail redesign' } as const
    const item = makeTestBotItem(7, { chat: owner })
    const next = 'rail-after-clear'
    const bot = { id: 'designer', folderWorkspaceId: 'designer', chatSessionId: 'home-chat' }
    const record = (sessionId: string) => {
      const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
      return {
        ...base,
        location: { ...base.location, workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
      }
    }
    const records = new Map([
      [
        owner.id,
        agentSessionConversationView({
          ...record(owner.id),
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            state: 'completed',
            callerKey: owner.id,
            operationId: 'clear-rail',
            replacementSessionId: next
          }
        })
      ],
      [
        next,
        agentSessionConversationView({
          ...record(next),
          location: { ...record(next).location, wslDistro: 'Ubuntu' }
        })
      ],
      [bot.chatSessionId, agentSessionConversationView(record(bot.chatSessionId))]
    ])
    const revision = {}
    const retired = new Set<string>()
    const unavailable = new Set<string>()
    const background = new Set<string>()
    const read = {
      getRecord: (id: string) => records.get(id) ?? null,
      isSessionUnreadable: (id: string) => unavailable.has(id),
      isSessionTabRetired: (id: string) => retired.has(id),
      isSessionInBackground: (id: string) => background.has(id),
      lineageRevision: () => revision,
      listRecords: () => {
        throw new Error('idle notes must not enumerate chat records')
      }
    }
    const route = createBotIdleItemChatRouter()
    const say = (sessionId: string, items: readonly (typeof item)[] = [item]) => {
      const work = botActiveWorkSection(items, [])
      const idle = work.idle ?? []
      const note = botIdleItemsNote(memo, sessionId, idle, route(bot, read, sessionId, idle))
      note?.given()
      return { context: work.text, action: note?.text ?? null }
    }
    expect(say('pr-review-chat')).toMatchObject({
      context: expect.stringContaining('#7 in progress'),
      action: null
    })
    expect(say(bot.chatSessionId).action).toBeNull()
    expect(say(owner.id).action).toBeNull()
    expect(say(next).action).toContain('Item 7 is In progress')
    const revised = [{ ...item, lastEventId: 'e11' }]
    retired.add(next)
    background.add(next)
    expect(say(bot.chatSessionId, revised).action).toBeNull()
    background.delete(next)
    expect(say('pr-review-chat', revised).action).toBeNull()
    expect(say(bot.chatSessionId, revised).action).toContain('Item 7 is In progress')
    expect(say(bot.chatSessionId, revised).action).toBeNull()
    expect(say(next, revised).action).toContain('Item 7 is In progress')
    retired.delete(next)
    expect(say(next, [{ ...item, lastEventId: 'e12' }]).action).toContain('Item 7 is In progress')
    expect(say(next, [{ ...item, status: 'done', lastEventId: 'e13' }]).action).toBeNull()

    const missingId = 'deleted-chat'
    const gone: (typeof item)[] = [
      { ...item, chat: { ...owner, id: missingId, gone: true }, lastEventId: 'e14' }
    ]
    unavailable.add(missingId)
    expect(say(bot.chatSessionId, gone).action).toBeNull()
    unavailable.delete(missingId)
    records.set(missingId, agentSessionConversationView(record(missingId)))
    expect(say(bot.chatSessionId, gone).action).toBeNull()
    expect(say(missingId, gone).action).toContain('Item 7 is In progress')

    records.delete(missingId)
    expect(say('pr-review-chat', gone).action).toBeNull()
    expect(say(bot.chatSessionId, gone).action).toContain('Item 7 is In progress')
    const moved = record(next)
    records.set(
      next,
      agentSessionConversationView({
        ...moved,
        location: { ...moved.location, workspaceId: folderWorkspaceKey('another-folder') }
      })
    )
    retired.add(next)
    expect(say(bot.chatSessionId, [{ ...item, lastEventId: 'e15' }]).action).toBeNull()
    records.delete(next)
    expect(say(bot.chatSessionId, [{ ...item, lastEventId: 'e16' }]).action).toBeNull()
  })

  it('is said again when the turn that had it never delivered it', () => {
    const memo = new Map<string, Map<number, string>>()
    const idle7 = [{ number: 7, key: 'e10', chatId: 'chat' }]
    const sessionForChat = (id: string) => id
    expect(botIdleItemsNote(memo, 'chat', idle7, sessionForChat)?.text).toContain('Item 7')
    expect(botIdleItemsNote(memo, 'chat', idle7, sessionForChat)?.text).toContain('Item 7')
  })

  it('points to worker-start --terminal --item when a terminal agent is already doing the work', () => {
    const sessionForChat = (id: string) => id
    const single = botIdleItemsNote(
      new Map(),
      'chat',
      [{ number: 7, key: 'e10', chatId: 'chat' }],
      sessionForChat
    )?.text
    expect(single).toContain("worker-start --terminal <handle> --item 7 --spec '...'")

    const multiple = botIdleItemsNote(
      new Map(),
      'chat',
      [
        { number: 7, key: 'e10', chatId: 'chat' },
        { number: 8, key: 'e11', chatId: 'chat' }
      ],
      sessionForChat
    )?.text
    expect(multiple).toContain("worker-start --terminal <handle> --item <n> --spec '...'")
  })
})

describe('a Waiting item nothing linked will wake', () => {
  const DAY = 24 * 60 * 60_000
  const now = 10 * DAY

  it('is idle once untouched a day, and not with a live worker or an active wait', () => {
    const waiting = (number: number, fields: Parameters<typeof makeTestBotItem>[1] = {}) =>
      makeTestBotItem(number, { status: 'waiting', lastActivityAt: now - DAY, ...fields })
    const items = [
      waiting(1),
      waiting(2, { lastActivityAt: now - DAY + 1 }),
      waiting(3, { links: [worker('working')] }),
      waiting(4, { links: [{ kind: 'automation', ref: 'a1', name: 'CI', active: true }] }),
      waiting(5, { links: [{ kind: 'automation', ref: 'a2', name: 'CI', active: false }] }),
      waiting(6, { snoozedUntil: now - 1 })
    ]
    const section = botActiveWorkSection(items, [], {
      now,
      lookItemNumbers: new Set([1, 2, 3, 4, 5, 6])
    })
    expect(section.idle).toEqual([
      { number: 1, key: 'e10', chatId: 'chat-home', waiting: { uid: 'uid-1' } },
      { number: 5, key: 'e10', chatId: 'chat-home', waiting: { uid: 'uid-5' } }
    ])
    expect(section.idleLookItems?.map(({ number, status }) => [number, status])).toEqual([
      [1, 'waiting'],
      [5, 'waiting']
    ])
  })

  it('stays said while a later read leaves it out, until the item changes', () => {
    const memo = new Map<string, Map<number, string>>()
    const say = (
      idle: ReturnType<typeof item>[],
      known = new Set(idle.map(({ number }) => number))
    ) => {
      const note = botIdleItemsNote(memo, 'chat', idle, (id) => id, known)
      note?.given()
      return note?.text ?? null
    }
    function item(number: number, key = 'e1') {
      return { number, key, chatId: 'chat', waiting: { uid: `uid-${number}` } }
    }
    expect(say([item(5)])).toContain('Item 5 ')
    expect(say([item(6)])).toContain('Item 6 ')
    expect(say([item(5)])).toBeNull()
    expect(say([item(5, 'e2')])).toContain('Item 5 ')
    // Read and found woken, it is forgotten with the next note, so it is said again when idle.
    expect(say([item(7)], new Set([5, 7]))).toContain('Item 7 ')
    expect(say([item(5, 'e2')])).toContain('Item 5 ')
  })

  it('is not idle while a PR watch will wake the bot for it; In progress still is', () => {
    const items = [
      makeTestBotItem(1, { status: 'waiting', lastActivityAt: now - DAY }),
      makeTestBotItem(2, { status: 'waiting', lastActivityAt: now - DAY }),
      makeTestBotItem(3)
    ]
    const section = botActiveWorkSection(items, [], { now, prWatched: new Set([1, 3]) })
    expect(section.idle?.map(({ number }) => number)).toEqual([2, 3])
  })

  it('names a Waiting item only while it still waits as read, when the note is said', async () => {
    const idle = [
      { number: 1, key: 'e1', chatId: 'chat', waiting: { uid: 'uid-1' } },
      { number: 2, key: 'e1', chatId: 'chat', waiting: { uid: 'uid-2' } },
      { number: 3, key: 'e1', chatId: 'chat', waiting: { uid: 'uid-3' } },
      { number: 4, key: 'e1', chatId: 'chat' }
    ]
    // Since the read, 1 was closed and 2 had a wait linked (a newer event); 3 is unchanged.
    const check = (said?: ReadonlyMap<number, string>, timeoutMs = IDLE_WAITING_CHECK_MS) => ({
      said,
      own: (item: { chatId: string }) => item.chatId === 'chat',
      timeoutMs
    })
    const now = await botIdleItemsNow(idle, check(), async (uids) => {
      expect(uids).toEqual(['uid-1', 'uid-2', 'uid-3'])
      return new Map([
        ['uid-2', 'e2'],
        ['uid-3', 'e1']
      ])
    })
    expect(now.map(({ number }) => number)).toEqual([3, 4])
    // Already said to this chat as it is, or another chat's: not checked here.
    const said = new Map([
      [1, 'w:e1'],
      [2, 'w:e1']
    ])
    const told = idle.slice(0, 2)
    const unused = () => Promise.reject(new Error('unused'))
    expect(await botIdleItemsNow(told, check(said), unused)).toBe(told)
    const elsewhere = [{ ...idle[2]!, chatId: 'other' }]
    expect(await botIdleItemsNow(elsewhere, check(), unused)).toBe(elsewhere)
    // A failed, late or out-of-time check leaves out only the Waiting items it would have said.
    const failed = await botIdleItemsNow(idle, check(new Map([[1, 'w:e1']])), unused)
    expect(failed.map(({ number }) => number)).toEqual([1, 4])
    const noTime = await botIdleItemsNow(idle, check(undefined, 0), async () => new Map())
    expect(noTime.map(({ number }) => number)).toEqual([4])
    vi.useFakeTimers()
    const late = botIdleItemsNow(idle, check(), () => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(IDLE_WAITING_CHECK_MS)
    expect((await late).map(({ number }) => number)).toEqual([4])
    vi.useRealTimers()
  })

  it('keeps what was said of an item its chat could not be routed to this turn', () => {
    const memo = new Map<string, Map<number, string>>()
    const seven = { number: 7, key: 'e1', chatId: 'a' }
    const nine = { number: 9, key: 'e1', chatId: 'b' }
    const say = (idle: (typeof seven)[], route: (chatId: string) => string | null) => {
      const note = botIdleItemsNote(memo, 'chat', idle, route)
      note?.given()
      return note?.text ?? null
    }
    expect(say([seven], () => 'chat')).toContain('Item 7 ')
    // Chat a's record can't be read (no route) while item 9 is newly idle.
    expect(say([seven, nine], (id) => (id === 'a' ? null : 'chat'))).toContain('Item 9 ')
    expect(say([seven, nine], () => 'chat')).toBeNull()
  })

  it('gives no note while one chat cannot be routed, so what was said stays said', async () => {
    const idle = [
      { number: 7, key: 'e1', chatId: 'chat' },
      { number: 9, key: 'e1', chatId: 'broken' }
    ]
    const turn = (sessionForChat: (chatId: string) => string | null) =>
      botTurnIdleItems(
        { idle },
        { sessionId: 'chat', said: undefined, looking: false, sessionForChat, timeoutMs: 500 },
        async () => new Map()
      )
    expect((await turn((id) => id)).sessionForChat).toBeDefined()
    const broken = await turn((id) => {
      if (id === 'broken') {
        throw new Error('records unreadable')
      }
      return id
    })
    expect(broken.sessionForChat).toBeUndefined()
    expect(broken.items).toEqual(idle)
  })

  it('gets the Waiting note, apart from In progress ones', () => {
    const sessionForChat = (id: string) => id
    const single = botIdleItemsNote(
      new Map(),
      'chat',
      [{ number: 7, key: 'e10', chatId: 'chat', waiting: { uid: 'uid-7' } }],
      sessionForChat
    )?.text
    expect(single).toBe(
      `[Orca: Item 7 has been Waiting over a day with nothing linked to wake you: if a wait or auto-continue will wake you, link the wait (\`${BOT_ORCA_CLI} bot item link 7 automation:<id>\`) or leave it; otherwise set Needs you or pick it back up.]`
    )
    const mixed = botIdleItemsNote(
      new Map(),
      'chat',
      [
        { number: 7, key: 'e10', chatId: 'chat', waiting: { uid: 'uid-7' } },
        { number: 8, key: 'e11', chatId: 'chat' },
        { number: 9, key: 'e12', chatId: 'chat', waiting: { uid: 'uid-9' } }
      ],
      sessionForChat
    )?.text
    expect(mixed?.split('\n')).toEqual([
      expect.stringMatching(/^\[Orca: Item 8 is In progress but nothing is running for it: /),
      expect.stringMatching(
        /^\[Orca: Items 7, 9 have been Waiting over a day .*item link <n> automation:<id>/
      )
    ])
  })
})

describe('an owner chat whose own items are in Needs you', () => {
  const asking = (number: number, chatId: string, lastEventId = 'e10') =>
    makeTestBotItem(number, {
      status: 'needs_you',
      chat: { id: chatId, kind: 'home', title: null },
      lastEventId,
      question: {
        eventId: lastEventId,
        text: 'Context',
        gist: 'Context',
        decisions: [{ question: 'Ship on Friday?', replies: [] }]
      }
    })

  it('is told its own asks, once until they change, so an answer in chat can clear them', () => {
    const memo = new Map<string, string>()
    const say = (items: ReturnType<typeof asking>[]) => {
      const note = botNeedsYouInChatNote(
        memo,
        'chat-home',
        botActiveWorkSection(items, []).needsYou!
      )
      note?.given()
      return note?.text ?? null
    }
    const text = say([asking(4, 'chat-home'), asking(5, 'chat-side')])
    expect(text).toContain('#4 "Item 4" asks: "Ship on Friday?"')
    expect(text).toContain("--status in-progress --comment 'You said in chat:")
    expect(text).not.toContain('#5')
    expect(say([asking(4, 'chat-home'), asking(5, 'chat-side')])).toBeNull()
    expect(say([asking(4, 'chat-home', 'e11')])).toContain('#4')
    expect(say([asking(5, 'chat-side')])).toBeNull()
  })
})
