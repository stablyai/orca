// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { AgentSessionExecutionLocation } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getDefaultNotificationSettings } from '../../../../../../shared/notifications/notification-settings-defaults'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { resetDeferredTabCompletionsForTest } from '@/attention/tab-deferred-completion-queue'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { dispatchStructuredTurnCompletionAttention } from './structured-attention-dispatch'

const HOME = folderWorkspaceKey('bot-home')
const OPENED = 'opened-thread-session'

const sessions = vi.hoisted(() => new Map<string, AgentSessionStatusSummary>())
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', async (actual) => ({
  ...(await actual<object>()),
  getStructuredAgentSessionStatusFeed: () => ({
    getSnapshot: () => sessions,
    getNamingSnapshot: () => new Map(),
    subscribe: () => () => {}
  })
}))
const delivered = vi.hoisted((): string[] => [])
vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: (args: { worktreeId: string }) =>
    delivered.push(args.worktreeId),
  readAgentAttentionNotificationSound: () => undefined
}))

const opened: StructuredTab = {
  ...makeStructuredChatTab({ id: 'tab-opened', worktreeId: HOME, entityId: OPENED }),
  contentType: 'agent-session'
}

const scope: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: HOME,
  workspaceKind: 'folder'
}

const { updateFolderWorkspace } = useAppStore.getState()

beforeEach(() => {
  sessions.clear()
  sessions.set(OPENED, {
    sessionId: OPENED,
    workspaceId: HOME,
    agent: 'codex',
    status: null,
    latestPrompt: '',
    updatedAt: 1
  })
  delivered.length = 0
  useAppStore.setState({
    activeWorktreeId: 'repo::/elsewhere',
    unifiedTabsByWorktree: { [HOME]: [opened] },
    folderWorkspaces: [makeFolderWorkspace({ id: 'bot-home' })],
    updateFolderWorkspace: async () => true
  })
})

afterEach(() => {
  resetDeferredTabCompletionsForTest()
  useAppStore.getState().removeAgentStatus(chatPaneKey(OPENED))
  useAppStore.getState().removeAgentStatus(chatPaneKey('worker-child'))
  useAppStore.setState({ updateFolderWorkspace, folderWorkspaces: [], unifiedTabsByWorktree: {} })
})

it('preserves deferred chat completions across awaitingUser alerts and drops stale retries once a newer turn starts', () => {
  const baseSettings = useAppStore.getState().settings ?? getDefaultSettings('/tmp')
  useAppStore.setState({
    settings: {
      ...baseSettings,
      notifications: {
        ...getDefaultNotificationSettings(),
        ...baseSettings.notifications,
        notifyOnlyWhenTabAgentsDone: true
      }
    }
  })

  const parentPaneKey = chatPaneKey(OPENED)
  const childPaneKey = chatPaneKey('worker-child')
  const now = Date.now()
  useAppStore
    .getState()
    .setAgentStatus(
      parentPaneKey,
      { agentType: 'codex', prompt: '', state: 'done' },
      undefined,
      undefined,
      { worktreeId: HOME }
    )
  useAppStore.getState().setAgentStatus(
    childPaneKey,
    {
      agentType: 'codex',
      prompt: '',
      state: 'working',
      orchestration: {
        taskId: 't-child',
        dispatchId: 'd-child',
        parentPaneKey,
        dispatchStatus: 'dispatched'
      }
    },
    undefined,
    undefined,
    { worktreeId: 'repo::/worker' }
  )

  delivered.length = 0
  // Ordinary completion is deferred while the orchestrated child worker runs.
  dispatchStructuredTurnCompletionAttention(
    opened,
    { scope, sessionId: OPENED, turnId: 'turn-1', outcome: 'success', completedAt: now - 1_000 },
    { kind: 'local' }
  )
  expect(delivered).toEqual([])

  // A completion-shaped needs-input alert fires immediately without clearing the deferred completion.
  dispatchStructuredTurnCompletionAttention(
    opened,
    {
      scope,
      sessionId: OPENED,
      turnId: 'turn-1-ask',
      outcome: 'success',
      awaitingUser: true,
      completedAt: now - 500
    },
    { kind: 'local' }
  )
  expect(delivered).toEqual([HOME])

  // Child worker settles -> deferred completion replays and delivers.
  delivered.length = 0
  useAppStore.getState().setAgentStatus(
    childPaneKey,
    {
      agentType: 'codex',
      prompt: '',
      state: 'done',
      orchestration: {
        taskId: 't-child',
        dispatchId: 'd-child',
        parentPaneKey,
        dispatchStatus: 'completed'
      }
    },
    undefined,
    undefined,
    { worktreeId: 'repo::/worker' }
  )
  expect(delivered).toEqual([HOME])

  // Defer another completion, start a newer working turn on the same pane, then settle the child:
  // the stale retry must NOT deliver while the newer turn is working.
  useAppStore.getState().setAgentStatus(
    childPaneKey,
    {
      agentType: 'codex',
      prompt: '',
      state: 'working',
      orchestration: {
        taskId: 't-child-2',
        dispatchId: 'd-child-2',
        parentPaneKey,
        dispatchStatus: 'dispatched'
      }
    },
    undefined,
    undefined,
    { worktreeId: 'repo::/worker' }
  )
  delivered.length = 0
  dispatchStructuredTurnCompletionAttention(
    opened,
    { scope, sessionId: OPENED, turnId: 'turn-2', outcome: 'success', completedAt: now + 200 },
    { kind: 'local' }
  )
  expect(delivered).toEqual([])

  useAppStore
    .getState()
    .setAgentStatus(
      parentPaneKey,
      { agentType: 'codex', prompt: '', state: 'working' },
      undefined,
      undefined,
      { worktreeId: HOME }
    )
  useAppStore.getState().setAgentStatus(
    childPaneKey,
    {
      agentType: 'codex',
      prompt: '',
      state: 'done',
      orchestration: {
        taskId: 't-child-2',
        dispatchId: 'd-child-2',
        parentPaneKey,
        dispatchStatus: 'completed'
      }
    },
    undefined,
    undefined,
    { worktreeId: 'repo::/worker' }
  )
  expect(delivered).toEqual([])
})
