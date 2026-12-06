import { expect, it } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { createBotIdleItemChatRouter } from './bot-idle-item-chat'
import { createBotTurnNotes } from './bot-turn-notes'

const BOT = { id: 'bot-1', folderWorkspaceId: 'bot-1', chatSessionId: 'chat-home' }
const CHATS = ['chat-home', 'chat-alpha', 'chat-bravo', 'chat-charlie']

function record(sessionId: string) {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  return agentSessionConversationView({
    ...base,
    location: { ...base.location, workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId) }
  })
}

// Chat records with a lineage index: a change to a chat the lineage cache watches rereads it.
function indexedRecords() {
  const rows = new Map(CHATS.map((id) => [id, record(id)]))
  let reads = 0
  let revision = {}
  const listeners = new Set<(ids: readonly string[], tabsChanged: boolean) => void>()
  return {
    records: {
      getRecord: (id: string) => {
        reads += 1
        return rows.get(id) ?? null
      },
      isSessionUnreadable: () => false,
      isSessionTabRetired: () => false,
      lineageRevision: () => revision,
      onRecordsChanged: (listener: (ids: readonly string[], tabsChanged: boolean) => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      listRecords: (): never => {
        throw new Error('idle notes must not enumerate chat records')
      }
    },
    reads: () => reads,
    changed: (...ids: string[]) => {
      revision = {}
      listeners.forEach((listen) => listen(ids, false))
    }
  }
}

// A turn's Waiting check is awaited; meanwhile another turn of the same bot, with no idle items,
// retires the bot's lineage cache. The first turn's routes are all read before that await, so it
// leaves nothing watched behind.
it.each([false, true])(
  'leaves no lineage watched when another turn retires the cache mid-check (look-around: %s)',
  async (looking) => {
    const store = indexedRecords()
    const router = createBotIdleItemChatRouter()
    const chat = (id: string) => ({ id, kind: 'chat' as const, title: null })
    const section = {
      text: '',
      key: 'k',
      idle: [
        { number: 7, key: 'e1', chatId: 'chat-alpha', waiting: { uid: 'uid-7' } },
        { number: 8, key: 'e1', chatId: 'chat-charlie' },
        { number: 9, key: 'e1', chatId: 'chat-bravo', waiting: { uid: 'uid-9' } },
        { number: 10, key: 'e1', chatId: 'chat-alpha' }
      ],
      idleLookItems: [
        { number: 7, title: 'Waits', chat: chat('chat-alpha'), status: 'waiting' as const },
        { number: 8, title: 'Works', chat: chat('chat-charlie'), status: 'working' as const }
      ]
    }
    let checking = (): void => {}
    const checked = new Promise<void>((resolve) => {
      checking = resolve
    })
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const notes = createBotTurnNotes({
      audience: () => ({ kind: 'owner' }),
      recentChats: async () => null,
      activeWork: async () => section,
      endedTurns: async () => 0,
      bot: () => ({ shares: [] }),
      routeIdleItems: (_botId, sessionId, items) =>
        router(BOT, store.records, sessionId, items, [{ id: BOT.id }]),
      waitingNow: async () => {
        checking()
        await held
        return new Map([
          ['uid-7', 'e1'],
          ['uid-9', 'e1']
        ])
      },
      isLookOpening: () => looking
    })
    const turn = notes.turnNote('chat-alpha', BOT.id, undefined, 'message-1')
    await checked
    // Another turn of the bot, with no idle items: the bot's cache is retired.
    router(BOT, store.records, 'chat-bravo', [], [{ id: BOT.id }])
    release()
    const text = (await turn)?.text ?? ''
    expect(text).toContain('Item 10 is In progress but nothing is running for it')
    expect(text).toContain('Item 7 has been Waiting over a day')
    expect(text.includes('Item 8 "Works" is In progress')).toBe(looking)
    const before = store.reads()
    store.changed(...CHATS)
    expect(store.reads()).toBe(before)
  }
)
