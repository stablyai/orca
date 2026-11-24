// @vitest-environment happy-dom
// End chat on a bot side chat's tab menu; a chat linked to an outside thread gets none, as in its row.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'

const home = vi.hoisted((): { links: { sessionId: string }[] } => ({ links: [] }))

vi.mock('@/lib/bot-host-status', () => ({ useBotHostHas: () => true }))
vi.mock('./bot-workspace', () => ({ useBotForWorkspace: () => BOT }))
vi.mock('./bot-chat-end', () => ({ endBotChatFromRow: vi.fn() }))
vi.mock('../../store/folder-workspaces/folder-workspace-record-index', () => ({
  selectFolderWorkspaceOnHost: () => ({ id: 'w1', externalConversations: home.links })
}))

const { ContextMenu, ContextMenuContent, ContextMenuTrigger } =
  await import('@/components/ui/context-menu')
const { BotChatEndTabMenuItem } = await import('./BotChatEndTabMenuItem')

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

function openTabMenu(sessionId: string): void {
  render(
    <ContextMenu>
      <ContextMenuTrigger>tab</ContextMenuTrigger>
      <ContextMenuContent>
        <BotChatEndTabMenuItem worktreeId="folder:w1" sessionId={sessionId} />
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
})
