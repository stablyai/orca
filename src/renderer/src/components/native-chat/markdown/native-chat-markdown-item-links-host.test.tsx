// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { openBotItemNumber } from '@/components/bots/items/bot-item-open'
import { stampBotHostEntries } from '@/lib/bot-catalog-host-entry'
import type * as BotCatalog from '@/lib/bot-catalog'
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
  useBots: (enabled: boolean) => (enabled ? [localBot, ...remoteBots] : [])
}))
vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => [] }))
vi.mock('@/components/bots/items/bot-item-open', () => ({
  openBotItemNumber: vi.fn(async () => 'opened')
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it("opens an item link on the paired bot that owns the chat, not the active workspace's bot", () => {
  useAppStore.setState({
    activeWorktreeId: 'folder:local-home',
    activeWorkspaceExecutionHostId: 'local'
  })
  const { getByRole } = render(
    <NativeChatVisualOwnerContext.Provider value={remoteChat}>
      <CommentMarkdown
        content="Done: [Release checklist](item:207)."
        extension={createNativeChatItemLinkExtension()}
      />
    </NativeChatVisualOwnerContext.Provider>
  )

  fireEvent.click(getByRole('link', { name: 'Release checklist' }))

  expect(vi.mocked(openBotItemNumber).mock.calls.map((call) => call.slice(0, 2))).toEqual([
    [{ bot: remoteBots[0], group: false }, 207]
  ])
})
