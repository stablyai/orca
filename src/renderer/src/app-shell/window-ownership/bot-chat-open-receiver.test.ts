// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { openBotChatTab } from '@/components/bots/chats/bot-session-open'
import { beginItemChatFollow } from '@/components/bots/items/opening/bot-item-beside-chat-open'
import { beginBotItemQuestionOpen } from '@/components/bots/items/opening/bot-item-question-chat-target'
import { openBotHome, readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { takeLinkOpenOrder } from '@/lib/links/link-open-request'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import type { BotOpenRequest, BotOpenTarget } from '#shared/window-ownership/bot-open-request'
import { applyBotOpenRequest } from './bot-open-routing-listener'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/bots/chats/bot-session-open', () => ({
  openBotChatTab: vi.fn(async () => true)
}))
vi.mock('@/lib/bot-hosts', async (orig) => ({
  ...(await orig<object>()),
  callBotRpc: vi.fn(async () => ({}))
}))
vi.mock('@/lib/bot-catalog', async (orig) => ({
  ...(await orig<object>()),
  readHostBots: vi.fn(),
  refreshBotHost: vi.fn(async () => {}),
  openBotHome: vi.fn(() => true)
}))

const request = (target: BotOpenTarget): BotOpenRequest => ({
  botId: fixtureCos.id,
  hostId: 'local',
  homeWorkspaceKey: `folder:${fixtureCos.folderWorkspaceId}`,
  target
})
const question = (questionId: string) =>
  request({
    kind: 'chat',
    sessionId: 'chat',
    question: { itemUid: 'item', questionId }
  })
const openedQuestions = () =>
  vi.mocked(openBotChatTab).mock.calls.map((call) => call[4]?.questionId ?? null)

beforeEach(() => {
  vi.mocked(readHostBots).mockReturnValue([fixtureCos])
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
  useAppStore.setState({ workspaceSessionReady: true, terminalStartupRestorationReady: true })
})
afterEach(() => {
  vi.clearAllMocks()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('yields to a question clicked in this window while the bot loads', async () => {
  const refresh = Promise.withResolvers<void>()
  vi.mocked(readHostBots).mockReturnValueOnce([])
  vi.mocked(refreshBotHost).mockReturnValueOnce(refresh.promise)
  const opening = applyBotOpenRequest(question('routed'), takeLinkOpenOrder())
  await vi.waitFor(() => expect(refreshBotHost).toHaveBeenCalled())
  beginBotItemQuestionOpen()
  refresh.resolve()
  await opening
  expect(openBotChatTab).not.toHaveBeenCalled()
  expect(toast.info).not.toHaveBeenCalled()
})

it('does not let an older routed chat that loads late cover a newer question', async () => {
  const refresh = Promise.withResolvers<void>()
  vi.mocked(readHostBots).mockReturnValueOnce([])
  vi.mocked(refreshBotHost).mockReturnValueOnce(refresh.promise)
  const older = applyBotOpenRequest(
    request({ kind: 'chat', sessionId: 'other' }),
    takeLinkOpenOrder()
  )
  await applyBotOpenRequest(question('newer'), takeLinkOpenOrder())
  refresh.resolve()
  await older
  expect(openedQuestions()).toEqual(['newer'])
})

it('does not let an older routed item waiting for startup cover a newer question', async () => {
  useAppStore.setState({ workspaceSessionReady: false })
  const older = applyBotOpenRequest(request({ kind: 'item', uid: 'older' }), takeLinkOpenOrder())
  const newer = applyBotOpenRequest(question('newer'), takeLinkOpenOrder())
  useAppStore.setState({ workspaceSessionReady: true })
  await Promise.all([older, newer])
  expect(openedQuestions()).toEqual(['newer'])
  expect(openBotHome).not.toHaveBeenCalled()
})

it('does not let the answering chat of an item opened earlier cover a newer question', async () => {
  const follow = beginItemChatFollow(fixtureCos, 'item', true)
  await applyBotOpenRequest(question('newer'), takeLinkOpenOrder())
  follow?.show()
  expect(follow).toBeDefined()
  expect(openedQuestions()).toEqual(['newer'])
  expect(callBotRpc).not.toHaveBeenCalled()
})

it('keeps a waiting question when newer input drops the item clicked after it', async () => {
  useAppStore.setState({ workspaceSessionReady: false })
  const waiting = applyBotOpenRequest(question('waiting'), takeLinkOpenOrder())
  const dropped = applyBotOpenRequest(
    request({ kind: 'item', uid: 'dropped', followChat: true }),
    takeLinkOpenOrder(),
    () => true
  )
  useAppStore.setState({ workspaceSessionReady: true })
  await Promise.all([waiting, dropped])
  expect(openedQuestions()).toEqual(['waiting'])
  expect(openBotHome).not.toHaveBeenCalled()
})
