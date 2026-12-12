// @vitest-environment happy-dom
// Guards #62732: a bot list reads the tab in front of the bot's home once, however many chat rows it
// draws. Each row's current marker comes from that one read, so a store write runs one front-tab
// selector per list.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useAppStore } from '@/store'
import type * as ActiveTabSelection from '@/store/slices/tabs/active-tab-selection'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotSidebarChats } from './BotSidebarChats'
import type { BotChatTree } from './use-bot-chat-tree'

let frontReads = 0

vi.mock('@/store/slices/tabs/active-tab-selection', async (importOriginal) => {
  const actual = await importOriginal<typeof ActiveTabSelection>()
  return {
    ...actual,
    // Each front-tab read counts once.
    selectFrontTab: (...args: Parameters<typeof actual.selectFrontTab>) => {
      frontReads += 1
      return actual.selectFrontTab(...args)
    }
  }
})

const NOW = 1_800_000_000_000
const HOME_KEY = folderWorkspaceKey('fw-ada')

const bot: Bot = {
  id: 'ada',
  name: 'Ada',
  hostId: 'local',
  folder: 'ada',
  folderWorkspaceId: 'fw-ada',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home',
  createdAt: 1,
  updatedAt: 1
}

function chat(chatId: string, origin: BotChatTreeChat['origin']): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin,
    live: 'idle',
    // Touched a minute ago: nothing is due to fold.
    lastActiveAt: NOW - 60_000,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}

const CHATS = [chat('home', 'home'), ...['a', 'b', 'c', 'd', 'e'].map((id) => chat(id, 'side'))]

const tree: BotChatTree = {
  chats: CHATS,
  workspaceChats: {},
  loadMore: () => {},
  state: 'ready',
  refreshFailed: false,
  landed: true,
  changeUnread: false,
  retry: () => {}
}

function homeTab(sessionId: string) {
  return {
    id: `tab-${sessionId}`,
    entityId: sessionId,
    groupId: 'group-home',
    worktreeId: HOME_KEY,
    contentType: 'agent-session' as const,
    label: sessionId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: NOW - 60_000,
    executionHostId: 'local' as const
  }
}

const NO_WORKSPACES: Worktree[] = []
const NO_CHILDREN = new Map<string, Worktree[]>()
const NO_STEPS = {}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  // The bot's home is the open workspace, chat c's tab in front.
  useAppStore.setState({
    activeView: 'terminal',
    activeWorkspaceKey: HOME_KEY,
    unifiedTabsByWorktree: { [HOME_KEY]: [homeTab('c'), homeTab('d')] },
    groupsByWorktree: {
      [HOME_KEY]: [
        {
          id: 'group-home',
          worktreeId: HOME_KEY,
          activeTabId: 'tab-c',
          tabOrder: ['tab-c', 'tab-d']
        }
      ]
    },
    activeGroupIdByWorktree: { [HOME_KEY]: 'group-home' }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function currentRows(container: HTMLElement): string[] {
  return [...container.querySelectorAll('[data-bot-sidebar-chat][aria-current="true"]')].map(
    (row) => row.getAttribute('data-bot-sidebar-chat') ?? ''
  )
}

it('reads the front tab once per store write for a list of six rows, and still marks the front row', () => {
  const { container } = render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <BotSidebarChats
          bot={bot}
          tree={tree}
          workspaces={NO_WORKSPACES}
          allWorkspaces={NO_WORKSPACES}
          lineageChildrenByParentIdentity={NO_CHILDREN}
          activeLine={undefined}
          steps={NO_STEPS}
          onStep={() => {}}
          showOlder={false}
          onToggleOlder={() => {}}
          onOpen={() => {}}
        />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
  expect(container.querySelectorAll('[data-bot-sidebar-chat]')).toHaveLength(CHATS.length)
  expect(currentRows(container)).toEqual(['c'])

  // A write the list doesn't draw: another bot's chat fold (field-keyed dispatch skips unrelated selectors).
  frontReads = 0
  act(() => {
    useAppStore.setState((state) => ({
      botChatFolds: { ...state.botChatFolds, 'other-bot-chat': 'folded' }
    }))
  })
  expect(frontReads).toBe(0)
  expect(currentRows(container)).toEqual(['c'])

  // A write to groupsByWorktree (for another worktree) wakes the list's single front-tab selector once, not once per row.
  frontReads = 0
  act(() => {
    useAppStore.setState((state) => ({
      groupsByWorktree: {
        ...state.groupsByWorktree,
        'other-wt': []
      }
    }))
  })
  expect(frontReads).toBe(1)
  expect(currentRows(container)).toEqual(['c'])
})
