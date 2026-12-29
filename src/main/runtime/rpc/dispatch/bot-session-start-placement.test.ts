// `bots.session.start` forwards the requesting pane's tabPlacement to new and reused chat tabs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../bots/core/bot.test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { BOT_METHODS } from '../methods/bots'

const startBotSession = vi.hoisted(() => vi.fn(async () => 'new-session'))
const showBotSessionTab = vi.hoisted(() => vi.fn(async () => {}))
const openEmptyBotChat = vi.hoisted(() => vi.fn<() => Promise<string | null>>(async () => null))

vi.mock('../../../bots/chats/bot-chat-session', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  startBotSession
}))
vi.mock('../../../bots/chats/bot-session-tab-show', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  showBotSessionTab
}))
vi.mock('../../../bots/chat-tree/bot-chat-tree-host', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  openEmptyBotChat
}))

const BOT = makeTestBot({ id: 'bot-1', agent: 'claude', folderWorkspaceId: 'home' })
let dispatcher: RpcDispatcher

beforeEach(() => {
  startBotSession.mockClear()
  showBotSessionTab.mockClear()
  openEmptyBotChat.mockReset().mockResolvedValue(null)
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([BOT])
  vi.spyOn(runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
  dispatcher = new RpcDispatcher({
    runtime,
    methods: BOT_METHODS.filter((method) => method.name === 'bots.session.start')
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

const start = (params: Record<string, unknown>) =>
  dispatcher.dispatch(
    { id: 'r1', authToken: '', method: 'bots.session.start', params: { botId: BOT.id, ...params } },
    { callerScope: { kind: 'host' }, clientKind: 'runtime' }
  )

describe('bots.session.start tabPlacement', () => {
  it.each([
    ['right pane', 'group-right'],
    ['left pane', 'group-left']
  ])('forwards %s groupId when creating a new chat', async (_label, groupId) => {
    const reply = await start({ agent: 'claude', tabPlacement: { groupId } })
    expect(reply.ok).toBe(true)
    expect(startBotSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: BOT.id, agent: 'claude' }),
      expect.objectContaining({ tabPlacement: { groupId } })
    )
  })

  it('forwards groupId when reusing an empty chat', async () => {
    openEmptyBotChat.mockResolvedValue('empty-session')
    const reply = await start({ agent: 'claude', tabPlacement: { groupId: 'group-right' } })
    expect(reply.ok).toBe(true)
    expect(showBotSessionTab).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: BOT.id, agent: 'claude' }),
      'empty-session',
      { placement: { groupId: 'group-right' } }
    )
  })

  it('omits tabPlacement when none is sent', async () => {
    const reply = await start({ agent: 'claude' })
    expect(reply.ok).toBe(true)
    expect(startBotSession.mock.calls[0]?.[2]).not.toHaveProperty('tabPlacement')
  })
})
