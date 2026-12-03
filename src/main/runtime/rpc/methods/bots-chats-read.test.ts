import { describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import SyncDatabase from '../../../sqlite/sync-database'
import { BotGroupStore } from '../../../bots/bot-group-store'
import { BOT_CHATS_READ_METHOD } from './bots-chats-read'

const RANGER_HOME = 'ranger-home'
const RANGER_SEAT = 'bot-group-member-ranger'
const DOCS_SEAT = 'bot-group-member-docs'

const room = vi.hoisted((): { store: unknown } => ({ store: null }))
vi.mock('../../../bots/bot-group-runtime', () => ({ runtimeBotGroups: () => room }))
vi.mock('../../../bots/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === RANGER_HOME ? { id: 'ranger', name: 'Ranger' } : null
}))

function setup() {
  const store = new BotGroupStore(new SyncDatabase(':memory:'))
  const group: BotGroup = {
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'ranger', sessionId: RANGER_SEAT },
      { botId: 'docs', sessionId: DOCS_SEAT }
    ],
    replyMode: { kind: 'all' }
  }
  store.put(group)
  store.append({
    id: 'post-1',
    groupId: group.id,
    author: { kind: 'owner' },
    text: 'Ship it',
    createdAt: 1,
    turns: [
      {
        operationId: 'op-1',
        botId: 'ranger',
        botName: 'Ranger',
        avatar: null,
        agent: 'claude',
        sessionId: RANGER_SEAT,
        reply: 'Shipped'
      }
    ]
  })
  room.store = store
  return store
}

const read = (chatId: string) =>
  BOT_CHATS_READ_METHOD.handler(
    { callerSessionId: RANGER_HOME, chatId },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read uses only the bot switch and its stubbed lookups.
    { runtime: { bots: { assertEnabled: () => {} } }, pairedDeviceId: undefined } as never
  )

describe('a bot reading its group room from its other chats', () => {
  it("reads its own seat's room and changes nothing; another bot's seat is refused", async () => {
    const store = setup()
    await expect(read(`chat:${RANGER_SEAT}`)).resolves.toMatchObject({
      bot: 'Ranger',
      room: 'Release',
      lines: [
        { sequence: 1, author: 'owner', text: 'Ship it' },
        { sequence: 1, author: 'Ranger', text: 'Shipped' }
      ]
    })
    expect(store.roomMessages('room-1', undefined)).toHaveLength(1)
    for (const chatId of [DOCS_SEAT, RANGER_HOME]) {
      await expect(read(chatId)).rejects.toThrow("is not Ranger's chat in a group room it is in")
    }
  })
})
