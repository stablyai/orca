// @vitest-environment happy-dom
// A chat link makes the bot's host open a tab, so only the bot's own transcript may offer it.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BotItemMarkdown } from '@/components/bots/items/BotItemMarkdown'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import {
  NativeChatVisualOwnerContext,
  type NativeChatVisualOwner
} from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type * as BotCatalog from '@/lib/bot-catalog'
import { stampBotHostEntries } from '@/lib/bot-catalog-host-entry'
import { callBotRpc } from '@/lib/bot-hosts'
import type * as BotHosts from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import { ActivityItemLinkBotContext } from './native-chat-markdown-item-links'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const CHAT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const TEXT = `See [the checklist](item:207) and [the PR chat](chat:${CHAT_ID}).`

const localBot = makeTestBot({ id: 'local-bot', folderWorkspaceId: 'local-home' })
const [remoteBot] = stampBotHostEntries('runtime:paired-server', [
  makeTestBot({ id: 'remote-bot', folderWorkspaceId: 'remote-home' })
])

const remoteChat: NativeChatVisualOwner = {
  target: { kind: 'environment', environmentId: 'paired-server' },
  sessionId: 'remote-home-chat',
  worktreeId: 'folder:remote-home'
}

vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalog>()),
  useBotsEnabled: () => true,
  useBots: (
    enabled: boolean,
    _part: string,
    select: (roster: unknown[]) => unknown = (roster) => roster
  ) => select(enabled ? [localBot, remoteBot] : [])
}))
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: vi.fn(() => new Promise(() => {}))
}))
vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => [] }))

beforeEach(() => {
  useAppStore.setState({ activeWorktreeId: 'folder:local-home' })
})

afterEach(() => {
  cancelPendingBotThreadOpen()
  cleanup()
  vi.clearAllMocks()
})

function linksIn(content: ReactNode): (string | null)[] {
  const { container } = render(content)
  expect(container.textContent).toBe('See the checklist and the PR chat.')
  return screen.queryAllByRole('link').map((link) => link.textContent)
}

it("opens a chat link in a bot's own transcript on that bot's host", () => {
  expect(
    linksIn(
      <NativeChatVisualOwnerContext.Provider value={remoteChat}>
        <NativeChatMarkdown content={TEXT} />
      </NativeChatVisualOwnerContext.Provider>
    )
  ).toEqual(['the checklist', 'the PR chat'])

  fireEvent.click(screen.getByRole('link', { name: 'the PR chat' }))
  expect(vi.mocked(callBotRpc).mock.calls).toEqual([
    [remoteBot, 'bots.chats.open', { botId: 'remote-bot', chatId: CHAT_ID }]
  ])
})

it('keeps only the item link in an Activity inbox item preview', () => {
  expect(
    linksIn(
      <ActivityItemLinkBotContext value={remoteBot}>
        <BotItemMarkdown text={TEXT} />
      </ActivityItemLinkBotContext>
    )
  ).toEqual(['the checklist'])
})

it("keeps only the item link in the Activity sidebar of the selected bot's Home", () => {
  expect(linksIn(<BotItemMarkdown text={TEXT} />)).toEqual(['the checklist'])
})
