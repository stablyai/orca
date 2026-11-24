// @vitest-environment happy-dom
// End chat on a bot side chat's tab menu; a chat linked to an outside thread gets none, as in its row,
// and neither does a tab on another host whose folder workspace id matches the bot's home.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

const home = vi.hoisted((): { links: { sessionId: string }[] } => ({ links: [] }))

vi.mock('@/lib/bot-host-status', () => ({ useBotHostHas: () => true }))
vi.mock('@/lib/bot-catalog', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  readBots: () => [BOT],
  readBotsEnabled: () => true,
  useBots: () => [BOT],
  useBotsEnabled: () => true
}))
vi.mock('./bot-chat-end', () => ({ endBotChatFromRow: vi.fn() }))
vi.mock('../../store/folder-workspaces/folder-workspace-record-index', () => ({
  selectFolderWorkspaceOnHost: () => ({ id: 'w1', externalConversations: home.links })
}))

const { ContextMenu, ContextMenuContent, ContextMenuTrigger } =
  await import('@/components/ui/context-menu')
const { BotChatEndTabMenuItem } = await import('./BotChatEndTabMenuItem')
const { useAppStore } = await import('@/store')

const BOT: Bot = {
  id: 'bot-1',
  name: 'Gardener',
  hostId: 'local',
  folder: 'gardener',
  folderWorkspaceId: 'w1',
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: 'home',
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

function openTabMenu(sessionId: string, executionHostId: ExecutionHostId = 'local'): void {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'folder:w1': [
        {
          id: 'tab-1',
          entityId: sessionId,
          groupId: 'group-1',
          worktreeId: 'folder:w1',
          contentType: 'agent-session',
          label: sessionId,
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          executionHostId
        }
      ]
    }
  })
  render(
    <ContextMenu>
      <ContextMenuTrigger>tab</ContextMenuTrigger>
      <ContextMenuContent>
        <BotChatEndTabMenuItem worktreeId="folder:w1" unifiedTabId="tab-1" sessionId={sessionId} />
      </ContextMenuContent>
    </ContextMenu>
  )
  fireEvent.contextMenu(screen.getByText('tab'))
}

afterEach(() => {
  cleanup()
  home.links = []
})

describe("a bot side chat's tab menu", () => {
  it('offers End chat on a side chat', () => {
    openTabMenu('side-1')
    expect(screen.getByRole('menuitem', { name: 'End chat' })).toBeTruthy()
  })

  it('offers no End chat on a chat linked to an outside thread', () => {
    home.links = [{ sessionId: 'side-1' }]
    openTabMenu('side-1')
    expect(screen.queryByRole('menuitem', { name: 'End chat' })).toBeNull()
  })

  it('offers no End chat on a tab of another host with the same folder workspace id', () => {
    openTabMenu('side-1', 'runtime:server-2')
    expect(screen.queryByRole('menuitem', { name: 'End chat' })).toBeNull()
  })
})
