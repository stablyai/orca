import { describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import type { BotItemLinkView } from '../../shared/bots/bot-items'
import { botActiveWorkSection, botIdleItemsNote } from './bot-active-work'
import {
  joinedTurnSections,
  type PendingNothingLive,
  type TurnSectionsMemo
} from './bot-turn-notes'
import { botNeedsYouInChatNote } from './bot-unanswered-question-note'
import { createBotIdleItemChatRouter } from './bot-idle-item-chat'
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

describe('joined turn sections', () => {
  const section = (key: string, text: string) => ({ key, text })
  const pending = (): PendingNothingLive => new Set()

  it('sends a list only when that list differs from the key last delivered', () => {
    const memo: TurnSectionsMemo = new Map()
    const pendingClear = pending()
    const recent = section('recent-a', 'RECENT_A')
    const work = section('work-a', 'WORK_A')
    const first = joinedTurnSections(memo, 'home', [recent, work], null, pendingClear)
    expect(first?.text).toBe('RECENT_A\n\nWORK_A')

    const recentChanged = joinedTurnSections(
      memo,
      'home',
      [section('recent-b', 'RECENT_B'), work],
      first?.key ?? null,
      pendingClear
    )
    expect(recentChanged?.text).toBe('RECENT_B')

    const workCleared = joinedTurnSections(
      memo,
      'home',
      [section('recent-b', 'RECENT_B'), { key: '[]', text: 'NONE' }],
      recentChanged?.key ?? null,
      pendingClear
    )
    expect(workCleared?.text).toBe('NONE')

    expect(
      joinedTurnSections(
        memo,
        'home',
        [section('recent-b', 'RECENT_B'), { key: '[]', text: 'NONE' }],
        workCleared?.key ?? null,
        pendingClear
      )
    ).toBeNull()
  })

  it('says the nothing-live notice again when that delivery did not land', () => {
    const memo: TurnSectionsMemo = new Map()
    const pendingClear = pending()
    const recent = section('recent-a', 'RECENT_A')
    const first = joinedTurnSections(
      memo,
      'home',
      [recent, section('work-a', 'WORK_A')],
      null,
      pendingClear
    )
    const cleared = [recent, { key: '[]', text: 'NONE' }] as const
    expect(joinedTurnSections(memo, 'home', cleared, first?.key ?? null, pendingClear)?.text).toBe(
      'NONE'
    )
    expect(joinedTurnSections(memo, 'home', cleared, first?.key ?? null, pendingClear)?.text).toBe(
      'NONE'
    )
  })

  it('does not invent a clear notice after two ordinary empty live-work reads', () => {
    const memo: TurnSectionsMemo = new Map()
    const pendingClear = pending()
    const empty = [null, { key: '[]', text: 'NONE' }] as const
    expect(joinedTurnSections(memo, 'home', empty, null, pendingClear)).toBeNull()
    expect(joinedTurnSections(memo, 'home', empty, null, pendingClear)).toBeNull()
  })

  it('does not invent a clear notice after resume when a suppressed empty slot was never said', () => {
    const memo: TurnSectionsMemo = new Map()
    const pendingClear = pending()
    const recent = section('recent-a', 'RECENT_A')
    const emptyWork = [recent, { key: '[]', text: 'NONE' }] as const
    const first = joinedTurnSections(memo, 'home', emptyWork, null, pendingClear)
    expect(first?.text).toBe('RECENT_A')
    expect(first?.key).toBe(JSON.stringify(['recent-a', null]))
    expect(joinedTurnSections(memo, 'home', emptyWork, first?.key ?? null, pendingClear)).toBeNull()
    // Resume clears delivery; the suppressed empty slot must not become a clear notice.
    expect(joinedTurnSections(memo, 'home', emptyWork, null, pendingClear)?.text).toBe('RECENT_A')
  })

  it('says the nothing-live notice again after resume when delivery is still null', () => {
    const memo: TurnSectionsMemo = new Map()
    const pendingClear = pending()
    const recent = section('recent-a', 'RECENT_A')
    joinedTurnSections(memo, 'home', [recent, section('work-a', 'WORK_A')], null, pendingClear)
    const cleared = [recent, { key: '[]', text: 'NONE' }] as const
    // Resume clears the delivered key; the first plan may also resend recent chats, but must
    // include the clear notice. given() never runs, so the next plan must still say NONE.
    expect(joinedTurnSections(memo, 'home', cleared, null, pendingClear)?.text).toContain('NONE')
    expect(joinedTurnSections(memo, 'home', cleared, null, pendingClear)?.text).toContain('NONE')
  })

  it('does not resend a confirmed clear after resume resets delivery', () => {
    const memo: TurnSectionsMemo = new Map()
    const pendingClear = pending()
    const recent = section('recent-a', 'RECENT_A')
    const first = joinedTurnSections(
      memo,
      'home',
      [recent, section('work-a', 'WORK_A')],
      null,
      pendingClear
    )
    const cleared = [recent, { key: '[]', text: 'NONE' }] as const
    const clearNotice = joinedTurnSections(memo, 'home', cleared, first?.key ?? null, pendingClear)
    expect(clearNotice?.text).toBe('NONE')
    // given() confirmed the clear.
    expect(
      joinedTurnSections(memo, 'home', cleared, clearNotice?.key ?? null, pendingClear)
    ).toBeNull()
    // Resume nulls delivery; recent chats may resend, but a confirmed clear must stay quiet.
    expect(joinedTurnSections(memo, 'home', cleared, null, pendingClear)?.text ?? '').not.toContain(
      'NONE'
    )
  })

  it('does not resend a list whose read was empty while another list changed', () => {
    const memo: TurnSectionsMemo = new Map()
    const pendingClear = pending()
    const first = joinedTurnSections(
      memo,
      'home',
      [section('recent-a', 'RECENT_A'), section('work-a', 'WORK_A')],
      null,
      pendingClear
    )
    const workChanged = joinedTurnSections(
      memo,
      'home',
      [null, section('work-b', 'WORK_B')],
      first?.key ?? null,
      pendingClear
    )
    expect(workChanged?.text).toBe('WORK_B')
    expect(
      joinedTurnSections(
        memo,
        'home',
        [section('recent-a', 'RECENT_A'), section('work-b', 'WORK_B')],
        workChanged?.key ?? null,
        pendingClear
      )
    ).toBeNull()
  })
})
