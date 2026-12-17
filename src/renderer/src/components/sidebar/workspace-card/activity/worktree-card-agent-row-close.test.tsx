// @vitest-environment happy-dom
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import {
  getStructuredAgentSessionStatusFeed,
  resetStructuredAgentSessionStatusFeedsForTests
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/chat-pane-address'
import type { AgentSessionStatusEvent } from '../../../../../../shared/agent-session/agent-session-wire'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { CompactAgentRow } from './worktree-card-compact-agent-row'
import { closeWorktreeAgentRow } from './worktree-agent-row-close'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const WORKTREE = 'repo::/wt-1'
const SESSION = 'working-session'
const chatTab: Tab = {
  id: 'chat-tab',
  entityId: SESSION,
  groupId: 'group',
  worktreeId: WORKTREE,
  executionHostId: 'local',
  contentType: 'agent-session',
  agentSessionAgent: 'claude',
  label: 'Fix bug',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}
const terminalTab: Tab = {
  id: 'terminal-tab',
  entityId: 'terminal-1',
  groupId: 'group',
  worktreeId: WORKTREE,
  contentType: 'terminal',
  label: 'Claude',
  customLabel: null,
  color: null,
  sortOrder: 1,
  createdAt: 1
}

function agentRow(paneKey: string, tabId: string, prompt: string): DashboardAgentRow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the compact row reads only these fields.
  return {
    paneKey,
    entry: {
      state: 'working',
      prompt,
      updatedAt: 1_000,
      stateStartedAt: 1_000,
      stateHistory: [],
      agentType: 'claude'
    },
    tab: { id: tabId, worktreeId: WORKTREE, title: 'Claude', customTitle: null },
    agentType: 'claude',
    rowSource: 'live',
    state: 'working',
    startedAt: 1_000
  } as unknown as DashboardAgentRow
}

const openTabIds = (): string[] =>
  (useAppStore.getState().unifiedTabsByWorktree[WORKTREE] ?? []).map((tab) => tab.id)

function renderRow(agent: DashboardAgentRow, onActivate: () => void): void {
  render(
    <TooltipProvider>
      <CompactAgentRow
        agent={agent}
        now={2_000}
        onActivate={onActivate}
        onClose={(row) => closeWorktreeAgentRow(WORKTREE, row)}
      />
    </TooltipProvider>
  )
}

const initial = useAppStore.getState()
let main: TabsDrawnFromMain | undefined
let stopFeed: (() => void) | undefined

beforeEach(async () => {
  useAppStore.setState({
    unifiedTabsByWorktree: { [WORKTREE]: [chatTab, terminalTab] },
    groupsByWorktree: {
      [WORKTREE]: [
        {
          id: 'group',
          worktreeId: WORKTREE,
          activeTabId: chatTab.id,
          tabOrder: [chatTab.id, terminalTab.id]
        }
      ]
    },
    tabsByWorktree: {
      [WORKTREE]: [
        {
          id: terminalTab.entityId,
          ptyId: null,
          worktreeId: WORKTREE,
          title: 'Claude',
          customTitle: null,
          color: null,
          sortOrder: 1,
          createdAt: 1
        }
      ]
    }
  })
  main = await drawTabsFromMain(useAppStore)
  useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()
  let emit: ((response: unknown) => void) | undefined
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ui: {},
      runtime: {
        subscribe: (_request: unknown, onResponse: (response: unknown) => void) => {
          emit = onResponse
          return { unsubscribe: () => {} }
        }
      }
    }
  })
  stopFeed = getStructuredAgentSessionStatusFeed({ kind: 'local' }).activate()
  await Promise.resolve()
  const snapshot: AgentSessionStatusEvent = {
    type: 'snapshot',
    sessions: [
      {
        sessionId: SESSION,
        workspaceId: WORKTREE,
        agent: 'claude',
        status: 'working',
        hostExecutionOwned: true,
        hostExecutionPhase: 'ready',
        latestPrompt: 'Fix bug',
        updatedAt: 1_000
      }
    ]
  }
  emit?.({ id: '1', ok: true, _meta: { runtimeId: 'local-rt' }, result: snapshot })
})

afterEach(() => {
  cleanup()
  stopFeed?.()
  resetStructuredAgentSessionStatusFeedsForTests()
  useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()
  main?.close()
  useAppStore.setState(initial, true)
})

it('asks before stopping a working agent from its row and keeps the row unopened', async () => {
  const onActivate = vi.fn()
  renderRow(agentRow(chatPaneKey(SESSION), chatTab.id, 'Fix bug'), onActivate)
  fireEvent.click(screen.getByRole('button', { name: 'Close Fix bug' }))
  await main!.settle()
  expect(useRunningTerminalCloseConfirmStore.getState().runningTerminalCloseConfirm?.copyKind).toBe(
    'chat-agent'
  )
  expect(openTabIds()).toEqual([chatTab.id, terminalTab.id])
  expect(onActivate).not.toHaveBeenCalled()
})

it('closes the tab behind a row with no running process without opening it', async () => {
  const onActivate = vi.fn()
  renderRow(
    agentRow(`${terminalTab.entityId}:11111111-1111-4111-8111-111111111111`, 'terminal-1', 'Ship'),
    onActivate
  )
  fireEvent.click(screen.getByRole('button', { name: 'Close Ship' }))
  await main!.settle()
  expect(openTabIds()).toEqual([chatTab.id])
  expect(onActivate).not.toHaveBeenCalled()
})
