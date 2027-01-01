// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  stubUsageLimitFeed,
  type FixtureUsageLimitStop
} from '@/component-fixtures/fixture-usage-limit-feed'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { botHostTarget } from '@/lib/bot-hosts'
import {
  getStructuredAgentSessionStatusFeed,
  resetStructuredAgentSessionStatusFeedsForTests
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { Bot } from '#shared/bot-types'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Worktree } from '#shared/worktree/types'
import type { BotChatTree } from '../../chat-tree/use-bot-chat-tree'
import { BotSidebarChats } from './BotSidebarChats'

const NOW = 1_800_000_000_000
const bot: Bot = Object.assign(makeTestBot({ id: 'ada', name: 'Ada', chatSessionId: 'home' }), {
  hostId: 'local' as const
})
const NO_WORKSPACES: Worktree[] = []
const NO_CHILDREN = new Map<string, Worktree[]>()
const NO_STEPS = {}

function stubUsageLimitFeedOnHost(
  hostId: ExecutionHostId,
  stops: readonly FixtureUsageLimitStop[]
): void {
  const feed = getStructuredAgentSessionStatusFeed(botHostTarget(hostId))
  const snapshot = new Map(
    stops.map((stop): [string, AgentSessionStatusSummary] => [
      stop.sessionId,
      {
        sessionId: stop.sessionId,
        workspaceId: stop.workspaceId,
        agent: 'claude',
        status: null,
        latestPrompt: '',
        updatedAt: 0,
        ...(stop.name ? { conversationName: stop.name } : {}),
        usageLimitContinue: {
          turnItemId: `cut-${stop.sessionId}`,
          resetsAt: stop.resetsAt,
          state: stop.auto ? 'scheduled' : 'off'
        }
      }
    ])
  )
  Object.assign(feed, {
    activate: () => () => {},
    getSnapshot: () => snapshot,
    subscribe: () => () => {}
  })
}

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

it('isolates local and paired-host usage-limit stops, skips finished workers, and surfaces itemNeedsYou', () => {
  stubUsageLimitFeed([
    {
      sessionId: 'worker-s1',
      workspaceId: 'wt-shared',
      name: 'w1',
      resetsAt: NOW + 60_000,
      auto: true
    }
  ])
  stubUsageLimitFeedOnHost('runtime:env-2', [
    {
      sessionId: 'worker-s3',
      workspaceId: 'wt-remote-only',
      name: 'w3',
      resetsAt: NOW + 120_000,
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

  const stoppedPairedHostChat: BotChatTreeChat = {
    chatId: 'c-paired-stopped',
    title: 'Paired host worker chat',
    origin: 'side',
    live: 'idle',
    lastActiveAt: NOW - 15_000,
    unread: false,
    closed: false,
    tab: true,
    running: [
      {
        key: 'worker:d3',
        title: 'w3',
        state: 'running',
        startedAt: NOW - 45_000,
        worktreeId: 'wt-remote-only',
        hostId: 'runtime:env-2'
      }
    ],
    runningTotal: 1,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }

  const finishedLocalChat: BotChatTreeChat = {
    chatId: 'c-finished',
    title: 'Past completed chat',
    origin: 'side',
    live: 'idle',
    lastActiveAt: NOW - 12_000,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [
      {
        key: 'worker:d-old',
        title: 'old-worker',
        state: 'done',
        startedAt: NOW - 120_000,
        settledAt: NOW - 90_000,
        worktreeId: 'wt-shared'
      }
    ],
    finishedTotal: 1,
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
    chats: [
      stoppedLocalChat,
      remoteTwinChat,
      stoppedPairedHostChat,
      finishedLocalChat,
      itemNeedsYouChat
    ],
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
  expect(stoppedRow.querySelector('[data-agent-spinner]')).toBeNull()
  expect(stoppedRow.querySelector('svg.text-status-warning')).not.toBeNull()
  expect(stoppedRow.getAttribute('aria-label')).not.toContain('Working')
  expect(stoppedRow.textContent).not.toContain('running')

  // Remote same-ID twin on runtime:env-1 must NOT be treated as stopped by local's stop.
  const remoteRow = container.querySelector('[data-bot-sidebar-chat="c-remote"]')!
  expect(remoteRow).not.toBeNull()
  expect(remoteRow.querySelector('[data-agent-spinner]')).not.toBeNull()
  expect(remoteRow.querySelector('svg.text-status-warning')).toBeNull()
  expect(remoteRow.getAttribute('aria-label')).toContain('Working')

  // Paired-host worker on runtime:env-2 whose own host reports a usage-limit stop shows stopped, not spinning.
  const pairedStoppedRow = container.querySelector('[data-bot-sidebar-chat="c-paired-stopped"]')!
  expect(pairedStoppedRow).not.toBeNull()
  expect(pairedStoppedRow.querySelector('[data-agent-spinner]')).toBeNull()
  expect(pairedStoppedRow.querySelector('svg.text-status-warning')).not.toBeNull()
  expect(pairedStoppedRow.getAttribute('aria-label')).not.toContain('Working')

  // Past chat with only finished workers in wt-shared stays idle and never inherits the stopped gauge.
  const finishedRow = container.querySelector('[data-bot-sidebar-chat="c-finished"]')!
  expect(finishedRow).not.toBeNull()
  expect(finishedRow.querySelector('[data-agent-spinner]')).toBeNull()
  expect(finishedRow.querySelector('svg.text-status-warning')).toBeNull()

  // Chat with unsnoozed needs_you item shows the corner dot AND end-of-row Needs you badge once.
  const itemRow = container.querySelector('[data-bot-sidebar-chat="c-item-ask"]')!
  expect(itemRow).not.toBeNull()
  expect(itemRow.querySelector('.bg-agent-question')).not.toBeNull()
  expect(itemRow.textContent).toContain('1 needs you')
  expect(itemRow.getAttribute('aria-label')).toContain('1 needs you')
  expect(itemRow.getAttribute('aria-label')).not.toContain('Waiting for you')
})

it('verifies paired-host stop-feed boundaries: empty feed stays working, other-host stop stays working, same-host stop turns stopped', () => {
  const pairedChat: BotChatTreeChat = {
    chatId: 'c-env-a',
    title: 'Paired env-a worker',
    origin: 'side',
    live: 'idle',
    lastActiveAt: NOW - 10_000,
    unread: false,
    closed: false,
    tab: true,
    running: [
      {
        key: 'worker:d-env-a',
        title: 'w-env-a',
        state: 'running',
        startedAt: NOW - 30_000,
        worktreeId: 'wt-paired',
        hostId: 'runtime:env-a'
      }
    ],
    runningTotal: 1,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }

  const tree: BotChatTree = {
    chats: [pairedChat],
    workspaceChats: {},
    loadMore: () => {},
    state: 'ready',
    refreshFailed: false,
    landed: true,
    changes: null,
    retry: () => {}
  }

  const renderSidebar = () =>
    render(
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

  // 1) Feed unarrived / empty for runtime:env-a -> stays working (no false-positive stop gauge).
  stubUsageLimitFeed([])
  stubUsageLimitFeedOnHost('runtime:env-a', [])
  const view1 = renderSidebar()
  const row1 = view1.container.querySelector('[data-bot-sidebar-chat="c-env-a"]')!
  expect(row1.querySelector('[data-agent-spinner]')).not.toBeNull()
  expect(row1.querySelector('svg.text-status-warning')).toBeNull()
  cleanup()
  resetStructuredAgentSessionStatusFeedsForTests()

  // 2) Only another paired host (runtime:env-b) reports stop for wt-paired -> runtime:env-a stays working.
  stubUsageLimitFeed([])
  stubUsageLimitFeedOnHost('runtime:env-a', [])
  stubUsageLimitFeedOnHost('runtime:env-b', [
    {
      sessionId: 'worker-env-b',
      workspaceId: 'wt-paired',
      name: 'w-env-b',
      resetsAt: NOW + 60_000,
      auto: true
    }
  ])
  const view2 = renderSidebar()
  const row2 = view2.container.querySelector('[data-bot-sidebar-chat="c-env-a"]')!
  expect(row2.querySelector('[data-agent-spinner]')).not.toBeNull()
  expect(row2.querySelector('svg.text-status-warning')).toBeNull()
  cleanup()
  resetStructuredAgentSessionStatusFeedsForTests()

  // 3) Same paired host (runtime:env-a) reports stop for wt-paired -> transitions to stopped gauge.
  stubUsageLimitFeed([])
  stubUsageLimitFeedOnHost('runtime:env-a', [
    {
      sessionId: 'worker-env-a',
      workspaceId: 'wt-paired',
      name: 'w-env-a',
      resetsAt: NOW + 60_000,
      auto: true
    }
  ])
  const view3 = renderSidebar()
  const row3 = view3.container.querySelector('[data-bot-sidebar-chat="c-env-a"]')!
  expect(row3.querySelector('[data-agent-spinner]')).toBeNull()
  expect(row3.querySelector('svg.text-status-warning')).not.toBeNull()
})
