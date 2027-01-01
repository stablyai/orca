// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { BotSidebarEntry } from './BotSidebarEntry'

const harness = vi.hoisted(() => {
  const value = { collapsed: true, toggleCollapsedGroup: vi.fn() }
  value.toggleCollapsedGroup.mockImplementation(() => {
    value.collapsed = false
  })
  return value
})

vi.mock('./BotRow', () => ({
  BotRow: ({
    fold,
    menuFooterExtra
  }: {
    fold: { open: boolean; onToggle: () => void } | null
    menuFooterExtra?: React.ReactNode
  }) => (
    <div data-bot-row="">
      <button
        type="button"
        aria-label="Expand bot"
        aria-expanded={fold?.open ?? false}
        onClick={() => fold?.onToggle()}
      >
        Chevron
      </button>
      {menuFooterExtra}
    </div>
  )
}))

vi.mock('../ordering/BotSidebarDragFrame', () => ({
  BotSidebarDragFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

vi.mock('./BotSidebarChats', () => ({
  BotSidebarChats: () => <div data-bot-sidebar-chat-list="">Home Chat · Child chat</div>
}))

vi.mock('./use-bot-sidebar-entry-workspaces', () => ({
  useBotSidebarEntryWorkspaces: () => ({
    ordered: [],
    workspaces: [],
    lineageChildrenByParentIdentity: new Map(),
    activeLine: undefined
  })
}))

vi.mock('@/lib/bot-host-views', () => ({ useBotHostOffline: () => null }))
vi.mock('@/lib/bot-own-work', () => ({
  useBotOwnChats: () => [],
  useBotStatusWorkers: () => []
}))
vi.mock('@/lib/workspace/ownership/window-ownership-index', () => ({
  getSidebarWorkspaceMarkerWindowKey: () => null,
  useWindowOwnershipIndex: () => ({})
}))
vi.mock('../../work/use-bot-worker-statuses', () => ({
  useBotLineLive: () => undefined,
  useLiveWorkspaceStatuses: () => new Map()
}))
vi.mock('../bot-auto-unfold-memory', () => ({ observeBotActiveLine: () => false }))
vi.mock('../bot-sidebar-child-presence', () => ({ setBotSidebarChildren: () => {} }))
vi.mock('../bot-sidebar-paging', () => ({
  useBotSidebarPaging: () => ({
    showAllWorkspaces: false,
    toggleWorkspaces: () => {},
    chatSteps: 0,
    setChatSteps: () => {},
    showOlderChats: false,
    toggleOlderChats: () => {}
  })
}))
vi.mock('../bots-sidebar-reveal-context', () => ({ useBotsRevealSettle: () => {} }))
vi.mock('../../hosts/bot-window-scope', () => ({
  useBotEntryShortcutWorkersLifecycle: () => {},
  useBotExpandedShortcutWorkersReport: () => {}
}))
vi.mock('@/store/actions', () => ({ appStoreActions: { toggleCollapsedGroup: harness.toggleCollapsedGroup } }))
vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: { collapsedGroups: { has: () => boolean } }) => unknown) =>
      selector({ collapsedGroups: { has: () => harness.collapsed } }),
    { getState: () => ({ collapsedGroups: { has: () => harness.collapsed } }) }
  )
}))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (key: string, selector: (value: unknown) => unknown) =>
    selector(key === 'collapsedGroups' ? { has: () => harness.collapsed } : true)
}))
vi.mock('../../chat-tree/use-bot-chat-tree', () => ({
  useBotOwnChatTree: () => ({
    chats: [{ chatId: 'home', title: 'Home Chat' }],
    state: 'ready',
    refreshFailed: false,
    landed: true,
    changes: null,
    retry: () => {},
    loadMore: () => {},
    workspaceChats: {}
  })
}))

afterEach(() => {
  cleanup()
  harness.collapsed = true
  harness.toggleCollapsedGroup.mockClear()
})

const bot: Bot = {
  id: 'entry-bot',
  name: 'Entry bot',
  hostId: 'local',
  folder: 'entry-bot',
  folderWorkspaceId: 'folder-entry-bot',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home-entry-bot',
  createdAt: 1,
  updatedAt: 1
}

const home = {
  id: bot.folderWorkspaceId,
  projectGroupId: 'bots',
  name: bot.name,
  folderPath: '/bots/entry-bot',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1
}

it('uses the row chevron to expand the existing inline chat tree below the BotRow', () => {
  const view = render(
    <BotSidebarEntry bot={bot} home={home} isActive={false} onOpen={() => {}} />
  )
  expect(document.querySelector('[data-bot-sidebar-chat-list]')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Expand bot' }))
  expect(harness.toggleCollapsedGroup).toHaveBeenCalledTimes(1)

  view.rerender(<BotSidebarEntry bot={bot} home={home} isActive={false} onOpen={() => {}} />)
  expect(document.querySelector('[data-bot-sidebar-chat-list]')).toBeTruthy()
  expect(folderWorkspaceKey(bot.folderWorkspaceId)).toBe('folder:folder-entry-bot')
})
