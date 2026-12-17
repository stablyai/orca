// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { hasPendingBotItemOpenRequest } from '@/components/bots/items/bot-item-open'
import { stampBotHostEntries } from '@/lib/bot-catalog-host-entry'
import type * as BotCatalog from '@/lib/bot-catalog'
import type * as BotCatalogRead from '@/lib/bot-catalog-read'
import type * as BotCatalogSnapshot from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import type * as BotHosts from '@/lib/bot-hosts'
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

vi.mock('@/lib/bot-catalog-read', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalogRead>()),
  useBotsEnabled: () => true,
  useBots: (enabled: boolean) => (enabled ? [localBot, ...remoteBots] : [])
}))
vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalog>()),
  useBotsEnabled: () => true,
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

function clickItemLink(): void {
  const { getByRole } = render(
    <NativeChatVisualOwnerContext.Provider value={remoteChat}>
      <CommentMarkdown
        content="Done: [Release checklist](item:207)."
        extension={createNativeChatItemLinkExtension()}
      />
    </NativeChatVisualOwnerContext.Provider>
  )
  fireEvent.click(getByRole('link', { name: 'Release checklist' }))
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
