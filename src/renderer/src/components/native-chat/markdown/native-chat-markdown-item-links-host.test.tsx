// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { hasPendingBotItemOpenRequest } from '@/components/bots/items/bot-item-open'
import { stampBotHostEntries } from '@/lib/bot-catalog-host-entry'
import type * as BotCatalog from '@/lib/bot-catalog'
import type * as BotCatalogSnapshot from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import type * as BotHosts from '@/lib/bot-hosts'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import {
  NativeChatVisualOwnerContext,
  type NativeChatVisualOwner
} from '../media/visuals/native-chat-visual-owner'
import { createNativeChatItemLinkExtension } from './native-chat-markdown-item-links'

const localBot = makeTestBot({ id: 'local-bot', folderWorkspaceId: 'local-home' })
// The catalog stamps a paired server's bots with that server's host.
const remoteBots = stampBotHostEntries('runtime:paired-server', [
  makeTestBot({ id: 'remote-bot', folderWorkspaceId: 'remote-home' }),
  makeTestBot({ id: 'remote-owner', folderWorkspaceId: 'remote-owner-home' })
])

const remoteChat: NativeChatVisualOwner = {
  target: { kind: 'environment', environmentId: 'paired-server' },
  sessionId: 'remote-home-chat',
  worktreeId: 'folder:remote-home'
}

vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalog>()),
  useBotsEnabled: () => true,
  useBots: (enabled: boolean) => (enabled ? [localBot, ...remoteBots] : []),
  // The owning bot's page is a workspace switch the link makes itself.
  openBotHome: (bot: { folderWorkspaceId: string }) => {
    useAppStore.setState({ activeWorktreeId: `folder:${bot.folderWorkspaceId}` })
    return true
  }
}))
vi.mock('@/lib/bot-catalog-snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalogSnapshot>()),
  readHostBots: (hostId: string) => (hostId === 'runtime:paired-server' ? remoteBots : [localBot])
}))
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: vi.fn()
}))
vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => [] }))

let answerItem: (owner: string) => void = () => {}

beforeEach(() => {
  useAppStore.setState({
    activeWorktreeId: 'folder:local-home',
    activeWorkspaceExecutionHostId: 'local',
    rightSidebarOpen: false
  })
  vi.mocked(callBotRpc).mockReturnValue(
    new Promise((resolve) => {
      answerItem = (owner) => resolve({ item: { uid: 'item-uid', owner: { botId: owner } } })
    })
  )
})

afterEach(() => {
  cancelPendingBotThreadOpen()
  cleanup()
  vi.clearAllMocks()
})

function clickLink(content: string, name: string): void {
  const { getByRole } = render(
    <NativeChatVisualOwnerContext.Provider value={remoteChat}>
      <CommentMarkdown content={content} extension={createNativeChatItemLinkExtension()} />
    </NativeChatVisualOwnerContext.Provider>
  )
  fireEvent.click(getByRole('link', { name }))
}

function clickItemLink(): void {
  clickLink('Done: [Release checklist](item:207).', 'Release checklist')
}

const CHAT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

function clickChatLink(): void {
  clickLink(`Asked in [the PR chat](chat:${CHAT_ID}).`, 'the PR chat')
}

/** Lets the item read's answer run through the open. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

it("opens an item link on the paired bot that owns the chat, not the active workspace's bot", () => {
  clickItemLink()

  expect(vi.mocked(callBotRpc).mock.calls.map((call) => call.slice(0, 2))).toEqual([
    [remoteBots[0], 'bots.items.owner.show']
  ])
})

it('drops a late item read once the user switched workspaces', async () => {
  clickItemLink()
  useAppStore.setState({ activeWorktreeId: 'folder:elsewhere' })
  answerItem('remote-bot')
  await settle()

  expect(hasPendingBotItemOpenRequest(remoteBots[0])).toBe(false)
  expect(useAppStore.getState().rightSidebarOpen).toBe(false)
})

it("opens an item another bot owns through that bot's page, which doesn't cancel it", async () => {
  clickItemLink()
  answerItem('remote-owner')
  await settle()

  expect(useAppStore.getState().activeWorktreeId).toBe('folder:remote-owner-home')
  expect(hasPendingBotItemOpenRequest(remoteBots[1])).toBe(true)
  expect(useAppStore.getState().rightSidebarOpen).toBe(true)
})

it('opens a chat link through bots.chats.open on the paired bot that owns the chat', () => {
  clickChatLink()

  expect(vi.mocked(callBotRpc).mock.calls).toEqual([
    [remoteBots[0], 'bots.chats.open', { botId: 'remote-bot', chatId: CHAT_ID }]
  ])
})

it('says so when the bot has no such open chat', async () => {
  const info = vi.spyOn(toast, 'info').mockImplementation(() => 0)
  vi.mocked(callBotRpc).mockRejectedValueOnce(
    new RuntimeRpcCallError({
      id: 'req-1',
      ok: false,
      error: { code: 'invalid_argument', message: `remote-bot has no chat ${CHAT_ID}.` }
    })
  )
  clickChatLink()
  await settle()

  expect(info.mock.calls.map((call) => call[0])).toEqual([
    "That chat is closed or isn't on this computer."
  ])
  expect(vi.mocked(callBotRpc)).toHaveBeenCalledTimes(1)
})
