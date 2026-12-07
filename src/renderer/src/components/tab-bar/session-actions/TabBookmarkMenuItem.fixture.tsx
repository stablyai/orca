import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ContextMenu, ContextMenuTrigger } from '../../ui/context-menu'
import { Toaster } from '../../ui/sonner'
import { SortableTabContextMenu } from '../terminal-tabs/SortableTabContextMenu'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  mutateAiVaultBookmarkState,
  type AiVaultBookmarkState
} from '../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { resetAiVaultSessionBookmarksForTests } from '../../right-sidebar/ai-vault/scope/ai-vault-session-bookmarks'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'

const WORKSPACE = folderWorkspaceKey('storefront')
const CHAT_SESSION = 'chat-checkout-retry'
const NOW = Date.UTC(2026, 11, 5, 12, 0)
const updatedAt = new Date(NOW - 12 * 60_000).toISOString()

const ROW: AiVaultSession = {
  id: 'local:claude:checkout-retry:/sessions/checkout-retry.jsonl',
  executionHostId: 'local',
  agent: 'claude',
  sessionId: 'checkout-retry',
  title: 'Retry failed card payments with backoff',
  cwd: '/repos/storefront',
  branch: 'main',
  model: null,
  filePath: '/sessions/checkout-retry.jsonl',
  codexHome: null,
  createdAt: updatedAt,
  updatedAt,
  modifiedAt: updatedAt,
  messageCount: 12,
  totalTokens: 0,
  previewMessages: [
    { role: 'user', text: 'Retry failed card payments', timestamp: updatedAt },
    { role: 'assistant', text: 'Retries now back off at 2, 4 and 8 seconds.', timestamp: updatedAt }
  ],
  queuedMessageCount: 0,
  subagentTranscriptCount: 0,
  resumeCommand: 'claude --resume checkout-retry',
  subagent: null,
  structuredSession: { sessionId: CHAT_SESSION, workspaceId: WORKSPACE }
}

/** The host's History lists the chat; `bookmarked` seeds the host's bookmark list. */
function seedHost(bookmarked: boolean): () => void {
  return () => {
    resetAiVaultSessionBookmarksForTests()
    window.api.aiVault.listSessions = async () => ({
      sessions: [ROW],
      issues: [],
      scannedAt: new Date(NOW).toISOString()
    })
    let state: AiVaultBookmarkState = {
      bookmarks: bookmarked
        ? [{ agent: ROW.agent, sessionId: ROW.sessionId, cwd: ROW.cwd, bookmarkedAt: NOW }]
        : []
    }
    window.api.ui.getAiVaultBookmarks = async () => state
    window.api.ui.mutateAiVaultBookmarks = async (mutation) => {
      state = mutateAiVaultBookmarkState(state, mutation, NOW)
      return state
    }
  }
}

function noop(): void {}

function ChatTabMenu(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="h-[360px] p-3">
      <Toaster toastOptions={{ className: 'font-sans text-sm' }} />
      <ContextMenu onOpenChange={setOpen}>
        <ContextMenuTrigger asChild>
          <div
            data-testid="chat-tab"
            className="inline-flex h-8 items-center rounded-md border border-border px-3 text-sm"
          >
            Retry failed card payments
          </div>
        </ContextMenuTrigger>
        <SortableTabContextMenu
          tab={{ id: 'chat-tab', worktreeId: WORKSPACE, color: null }}
          unifiedTabId="chat-tab"
          groupId="group"
          isActive
          open={open}
          tabCount={2}
          hasTabsToRight={false}
          hasTabsToLeft
          isPinned={false}
          onActivate={noop}
          onClose={noop}
          onCloseOthers={noop}
          onCloseToRight={noop}
          onCloseToLeft={noop}
          onRenameOpen={noop}
          onSetTabColor={noop}
          onTogglePin={noop}
          canSplitTerminal={false}
          nativeChat={{ sessionId: CHAT_SESSION, agent: 'claude' }}
        />
      </ContextMenu>
    </div>
  )
}

function openMenu(frame: HTMLElement): Promise<void> {
  const tab = frame.querySelector<HTMLElement>('[data-testid="chat-tab"]')
  const box = tab?.getBoundingClientRect()
  tab?.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      clientX: (box?.left ?? 0) + 20,
      clientY: (box?.bottom ?? 0) - 4
    })
  )
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, 600)
  return promise
}

const store = {
  folderWorkspaces: [makeFolderWorkspace({ id: 'storefront', folderPath: '/repos/storefront' })]
}

/** A chat tab's menu offers Add Bookmark once History lists its conversation. */
export const notBookmarked = defineFixture({
  width: 360,
  store,
  setup: seedHost(false),
  render: () => <ChatTabMenu />,
  interact: openMenu
})

/** A bookmarked chat's menu offers Remove Bookmark. */
export const bookmarked = defineFixture({
  width: 360,
  store,
  setup: seedHost(true),
  render: () => <ChatTabMenu />,
  interact: openMenu
})
