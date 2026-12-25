// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toast } from 'sonner'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { openBotChatTab } from '@/components/bots/bot-session-open'
import {
  beginBotItemQuestionOpen,
  isCurrentBotItemQuestionOpen
} from '@/components/bots/items/bot-item-question-chat-target'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { takeLinkOpenOrder } from '@/lib/links/link-open-request'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import type { BotOpenRequest, BotOpenTarget } from '#shared/window-ownership/bot-open-request'
import { applyBotOpenRequest } from './bot-open-routing-listener'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/bots/bot-session-open', () => ({ openBotChatTab: vi.fn(async () => true) }))
vi.mock('@/lib/bot-catalog', async (orig) => ({
  ...(await orig<object>()),
  readHostBots: vi.fn(),
  refreshBotHost: vi.fn(async () => {})
}))

const request = (target: BotOpenTarget): BotOpenRequest => ({
  botId: fixtureCos.id,
  hostId: 'local',
  homeWorkspaceKey: `folder:${fixtureCos.folderWorkspaceId}`,
  target
})
const question = (questionId: string, expired?: true) =>
  request({
    kind: 'chat',
    sessionId: 'chat',
    question: { itemUid: 'item', questionId, ...(expired ? { expired } : {}) }
  })
const openedQuestions = () =>
  vi.mocked(openBotChatTab).mock.calls.map((call) => call[4]?.questionId ?? null)
const setReady = (ready: boolean) =>
  useAppStore.setState({ workspaceSessionReady: ready, terminalStartupRestorationReady: ready })

beforeEach(() => {
  vi.mocked(readHostBots).mockReturnValue([fixtureCos])
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
  setReady(true)
})
afterEach(() => {
  vi.clearAllMocks()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('opens only the newest of two questions that waited for this window to load', async () => {
  setReady(false)
  const opening = [
    applyBotOpenRequest(question('older'), takeLinkOpenOrder()),
    applyBotOpenRequest(question('newer'), takeLinkOpenOrder())
  ]
  setReady(true)
  await Promise.all(opening)
  expect(openedQuestions()).toEqual(['newer'])
  expect(toast.info).not.toHaveBeenCalled()
})

it('yields to a question clicked in this window while the routed one waits', async () => {
  setReady(false)
  const opening = applyBotOpenRequest(question('routed'), takeLinkOpenOrder())
  const local = beginBotItemQuestionOpen()
  setReady(true)
  const localOpen = watchChatOpenIntent()
  onTestFinished(localOpen.stop)
  await opening
  expect(openBotChatTab).not.toHaveBeenCalled()
  expect(isCurrentBotItemQuestionOpen(local)).toBe(true)
  expect(localOpen.moved()).toBe(false)
  expect(toast.info).not.toHaveBeenCalled()
})

it.each(['settings', 'connectors', 'home'] as const)(
  'yields to a newer routed %s open while this window loads',
  async (kind) => {
    setReady(false)
    const opening = applyBotOpenRequest(question('older'), takeLinkOpenOrder())
    const newer = applyBotOpenRequest(request({ kind }), takeLinkOpenOrder())
    setReady(true)
    await Promise.all([opening, newer])
    expect(openBotChatTab).not.toHaveBeenCalled()
    expect(toast.info).not.toHaveBeenCalled()
  }
)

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

it('says in this window that an expired question was lost, without opening the chat', async () => {
  await applyBotOpenRequest(question('late', true), takeLinkOpenOrder())
  expect(openBotChatTab).not.toHaveBeenCalled()
  expect(toast.info).toHaveBeenCalledExactlyOnceWith("Couldn't find that message.")
})

const backgroundLink = request({ kind: 'web', url: 'https://example.org/', background: true })

it('says once that a background link took over a question while this window loads', async () => {
  setReady(false)
  const opening = [question('waiting'), backgroundLink].map((open) =>
    applyBotOpenRequest(open, takeLinkOpenOrder())
  )
  setReady(true)
  await Promise.all(opening)
  expect(openBotChatTab).not.toHaveBeenCalled()
  expect(toast.info).toHaveBeenCalledExactlyOnceWith("Couldn't find that message.")
})

it('stays quiet about a question the user replaced after the background link', async () => {
  setReady(false)
  const opening = [question('older'), backgroundLink, question('newer')].map((open) =>
    applyBotOpenRequest(open, takeLinkOpenOrder())
  )
  setReady(true)
  await Promise.all(opening)
  expect(openedQuestions()).toEqual(['newer'])
  expect(toast.info).not.toHaveBeenCalled()
})
