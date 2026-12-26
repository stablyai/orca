// `orca bot chats open --focus` on a bot group member's chat must not give it a tab of its own: the
// window opens the group room for a focused member chat that has none.
import { beforeEach, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'
import { BOT_CHATS_METHODS } from './bots-chats'

const showBotSessionTab = vi.hoisted(() => vi.fn(async () => {}))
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
const focusLaunchedChatInHostWindow = vi.fn()

function open(chatId: string, focus: boolean) {
  const method = BOT_CHATS_METHODS.find((entry) => entry.name === 'bots.chats.open')!
  const runtime: OrcaRuntimeService = Object.assign(Object.create(null), {
    bots: { assertEnabled: () => {}, list: () => [{ ...SCOUT, shares: [] }] },
    lookAround: undefined,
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
})

it('focuses a member chat for the window to open its room, making no tab for it', async () => {
  await expect(open(MEMBER, true)).resolves.toMatchObject({ sessionId: MEMBER, focused: true })
  expect(showBotSessionTab).not.toHaveBeenCalled()
  expect(focusLaunchedChatInHostWindow).toHaveBeenCalledWith(folderWorkspaceKey('home-0'), MEMBER)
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
