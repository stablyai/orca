import { beforeEach, expect, it, vi } from 'vitest'
import type * as BotHosts from '@/lib/bot-hosts'
import { callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { openBotSession } from '../bot-session-open'
import { openBotItemChat } from './bot-item-chat-open'

vi.mock('@/lib/bot-hosts', async (original) => ({
  ...(await original<typeof BotHosts>()),
  callBotRpc: vi.fn()
}))
vi.mock('../bot-session-open', () => ({ openBotSession: vi.fn() }))

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ activeWorktreeId: 'folder:before' })
})

/** Clicks Chat, does `meanwhile` while the host is asked, then lets it answer the current Home. */
async function clickThenAnswer(
  meanwhile: (page: AbortController) => void,
  kind: 'home' | 'chat' = 'chat'
): Promise<void> {
  const answer = Promise.withResolvers<{ sessionId: string }>()
  vi.mocked(callBotRpc).mockReturnValueOnce(answer.promise)
  const page = new AbortController()
  const item = { uid: 'item-1', chat: { id: 'old-home', kind, title: null } }
  const opening = openBotItemChat(fixtureCos, item, 'old-home', page.signal, null)
  meanwhile(page)
  answer.resolve({ sessionId: 'new-home' })
  await opening
}

it('a late answer opens the chat only while the user is still there', async () => {
  await clickThenAnswer(() => useAppStore.setState({ activeWorktreeId: 'folder:elsewhere' }))
  await clickThenAnswer((page) => page.abort())
  expect(openBotSession).not.toHaveBeenCalled()

  await clickThenAnswer(() => {})
  // An open page still calls the replaced chat Home.
  await clickThenAnswer(() => {}, 'home')
  expect(vi.mocked(openBotSession).mock.calls).toEqual([
    [fixtureCos, 'new-home'],
    [fixtureCos, 'new-home']
  ])
})
