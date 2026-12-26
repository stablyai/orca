// `orca bot chats open --focus` on a bot group member's chat must not give it a tab of its own: the
// window opens the group room for a focused member chat that has none.
import { beforeEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../../shared/bots/groups/bot-group'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'
import { BOT_CHATS_METHODS } from './bots-chats'

const showBotSessionTab = vi.hoisted(() => vi.fn(async () => {}))
const groups = vi.hoisted((): { list: BotGroup[]; broken?: boolean } => ({ list: [] }))
vi.mock('../../construction/bot-subsystems-slot', () => ({
  loadBotSubsystems: async () => ({
    runtimeBotGroups: () => ({
      store: {
        list: () => {
          if (groups.broken) {
            throw new Error('unreadable')
          }
          return groups.list
        }
      }
    })
  })
}))
vi.mock('../../orchestration/db/orchestration-db-class', () => ({
  loadOrchestrationDbClass: async () => {}
}))
vi.mock('../../../bots/chats/bot-session-tab-show', () => ({ showBotSessionTab }))
vi.mock('./bots-chat-reach', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  botChatForOpen: async (_runtime: unknown, _bot: unknown, sessionId: string) => ({
    title: 'Chat',
    sessionId
  })
}))

const MEMBER = 'bot-group-member-scout'
const SCOUT = { id: 'bot-0', name: 'Scout', folderWorkspaceId: 'home-0', chatSessionId: 'home' }
const ROOM: BotGroup = {
  id: 'room-1',
  name: 'Release',
  hostId: 'local',
  revision: 1,
  createdAt: 0,
  folder: '/work/release',
  folderWorkspaceId: 'release',
  replyMode: { kind: 'all' },
  members: [{ botId: SCOUT.id, sessionId: MEMBER }]
}
const focusLaunchedChatInHostWindow = vi.fn()
let hasWindow = true

function open(chatId: string, focus: boolean) {
  const method = BOT_CHATS_METHODS.find((entry) => entry.name === 'bots.chats.open')!
  const runtime: OrcaRuntimeService = Object.assign(Object.create(null), {
    bots: { assertEnabled: () => {}, list: () => [{ ...SCOUT, shares: [] }] },
    lookAround: undefined,
    isAuthoritativeWindowLive: () => hasWindow,
    focusLaunchedChatInHostWindow
  })
  const context: RpcContext = Object.assign(Object.create(null), {
    runtime,
    caller: { kind: 'desktop' },
    pairedDeviceId: undefined
  })
  return method.handler({ bot: SCOUT.name, chatId, ...(focus ? { focus } : {}) }, context)
}

beforeEach(() => {
  showBotSessionTab.mockClear()
  focusLaunchedChatInHostWindow.mockClear()
  groups.list = [ROOM]
  groups.broken = false
  hasWindow = true
})

it('focuses a member chat for the window to open its room, making no tab for it', async () => {
  await expect(open(MEMBER, true)).resolves.toMatchObject({ focused: true, opensRoom: true })
  expect(showBotSessionTab).not.toHaveBeenCalled()
  expect(focusLaunchedChatInHostWindow).toHaveBeenCalledWith(folderWorkspaceKey('home-0'), MEMBER)
})

it('gives no tab to a former member chat, which its room still holds', async () => {
  groups.list = [{ ...ROOM, members: [], formerSessionIds: [MEMBER] }]
  await expect(open(MEMBER, true)).resolves.toMatchObject({ opensRoom: true })
  expect(showBotSessionTab).not.toHaveBeenCalled()
})

it.each([
  ['there is no window to open the room', () => (hasWindow = false)],
  ['its group was deleted', () => (groups.list = [])],
  [
    'the room store cannot be read',
    () => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      groups.broken = true
    }
  ]
])('gives a member chat its tab when %s', async (_, arrange) => {
  arrange()
  const opened = await open(MEMBER, true)
  expect(opened).not.toHaveProperty('opensRoom')
  expect(showBotSessionTab).toHaveBeenCalledWith(expect.anything(), expect.anything(), MEMBER, {
    activate: true
  })
})

it.each([
  ['a member chat opened without focus', MEMBER, false],
  ['any other chat', 'chat-1', true]
])('gives %s its tab as before', async (_, chatId, focus) => {
  await open(chatId, focus)
  expect(showBotSessionTab).toHaveBeenCalledWith(expect.anything(), expect.anything(), chatId, {
    activate: focus
  })
})
