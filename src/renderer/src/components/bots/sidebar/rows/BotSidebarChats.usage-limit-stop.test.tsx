// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubUsageLimitFeed } from '@/component-fixtures/fixture-usage-limit-feed'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { resetStructuredAgentSessionStatusFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { Bot } from '../../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../../shared/bots/core/bot.test-fixture'
import type { BotChatTreeChat } from '../../../../../../shared/bots/chat-tree/bot-chat-tree'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { BotChatTree } from '../../chat-tree/use-bot-chat-tree'
import { BotSidebarChats } from './BotSidebarChats'

const NOW = 1_800_000_000_000
const bot: Bot = Object.assign(makeTestBot({ id: 'ada', name: 'Ada', chatSessionId: 'home' }), {
  hostId: 'local' as const
})
const NO_WORKSPACES: Worktree[] = []
const NO_CHILDREN = new Map<string, Worktree[]>()
const NO_STEPS = {}

vi.mock('@/lib/bot-own-work', () => ({
  useConfirmedBotOthersWorkScope: () => ({
    hasChat: () => false,
    hasPane: () => false,
    hasDispatch: () => false,
    hasWorkspace: () => false
  })
}))

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})

afterEach(() => {
  cleanup()
  resetStructuredAgentSessionStatusFeedsForTests()
  vi.useRealTimers()
})

it('shows stopped on the local stopped worker, keeps a remote same-ID twin working, and surfaces itemNeedsYou on the sidebar row badge', () => {
  stubUsageLimitFeed([
    {
      sessionId: 'worker-s1',
      workspaceId: 'wt-shared',
      name: 'w1',
      resetsAt: NOW + 60_000,
      auto: true
    }
  ])

  const stoppedLocalChat: BotChatTreeChat = {
    chatId: 'c-stopped',
    title: 'Fix deploy script',
    origin: 'side',
    live: 'idle',
    lastActiveAt: NOW - 30_000,
    unread: false,
    closed: false,
    tab: true,
    running: [
      {
        key: 'worker:d1',
        title: 'w1',
        state: 'running',
        startedAt: NOW - 60_000,
        worktreeId: 'wt-shared'
      }
    ],
    runningTotal: 1,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }

  const remoteTwinChat: BotChatTreeChat = {
    chatId: 'c-remote',
    title: 'Remote worker chat',
    origin: 'side',
    live: 'idle',
    lastActiveAt: NOW - 20_000,
    unread: false,
    closed: false,
    tab: true,
    running: [
      {
        key: 'worker:d2',
        title: 'w2',
        state: 'running',
        startedAt: NOW - 50_000,
        worktreeId: 'wt-shared',
        hostId: 'runtime:env-1'
      }
    ],
    runningTotal: 1,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }

  const itemNeedsYouChat: BotChatTreeChat = {
    chatId: 'c-item-ask',
    title: 'Confirm rollout window',
    origin: 'side',
    live: 'idle',
    itemNeedsYou: true,
    lastActiveAt: NOW - 10_000,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }

  const tree: BotChatTree = {
    chats: [stoppedLocalChat, remoteTwinChat, itemNeedsYouChat],
    workspaceChats: { 'wt-shared': 'c-stopped' },
    loadMore: () => {},
    state: 'ready',
    refreshFailed: false,
    landed: true,
    changes: null,
    retry: () => {}
  }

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

  const stoppedRow = container.querySelector('[data-bot-sidebar-chat="c-stopped"]')!
  expect(stoppedRow).not.toBeNull()
  expect(stoppedRow.querySelector('.agent-working-spinner')).toBeNull()
  expect(stoppedRow.querySelector('svg.text-status-warning')).not.toBeNull()
  expect(stoppedRow.getAttribute('aria-label')).not.toContain('Working')
  expect(stoppedRow.textContent).not.toContain('running')

  // Remote same-ID twin on runtime:env-1 must NOT be treated as stopped by local's stop.
  const remoteRow = container.querySelector('[data-bot-sidebar-chat="c-remote"]')!
  expect(remoteRow).not.toBeNull()
  expect(remoteRow.querySelector('.agent-working-spinner')).not.toBeNull()
  expect(remoteRow.querySelector('svg.text-status-warning')).toBeNull()
  expect(remoteRow.getAttribute('aria-label')).toContain('Working')

  // Chat with unsnoozed needs_you item shows the corner dot AND end-of-row Needs you badge once.
  const itemRow = container.querySelector('[data-bot-sidebar-chat="c-item-ask"]')!
  expect(itemRow).not.toBeNull()
  expect(itemRow.querySelector('.bg-agent-question')).not.toBeNull()
  expect(itemRow.textContent).toContain('1 needs you')
  expect(itemRow.getAttribute('aria-label')).toContain('1 needs you')
  expect(itemRow.getAttribute('aria-label')).not.toContain('Waiting for you')
})
