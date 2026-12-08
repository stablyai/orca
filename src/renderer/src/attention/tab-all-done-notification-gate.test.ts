// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultNotificationSettings } from '../../../shared/notifications/notification-settings-defaults'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import { createAgentCompletionCoordinator } from '@/components/terminal-pane/agent-completion/agent-completion-coordinator'
import { shouldDeferTabCompletionNotification } from './tab-all-done-notification-gate'
import {
  clearDeferredTabCompletionForPane,
  resetDeferredTabCompletionsForTest,
  retainDeferredTabCompletion
} from './tab-deferred-completion-queue'

const WORKTREE_ID = 'repo-1::/tmp/wt-alpha'
const WORKER_WORKTREE_ID = 'repo-2::/tmp/wt-worker'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const LEAF_C = '33333333-3333-4333-8333-333333333333'
const LEAF_D = '44444444-4444-4444-8444-444444444444'
const TAB_SPLIT_PANE_A = makePaneKey('tab-split', LEAF_A)
const TAB_SPLIT_PANE_B = makePaneKey('tab-split', LEAF_B)
const TAB_SPLIT_PANE_C = makePaneKey('tab-split', LEAF_D)
const OTHER_TAB_PANE = makePaneKey('tab-other', LEAF_C)
const CHAT_PARENT_PANE = chatPaneKey('parent-session-1')
const WORKER_CHILD_PANE = chatPaneKey('worker-child-1')
const WORKER_GRANDCHILD_PANE = chatPaneKey('worker-grandchild-1')

function makeTab(id: string, title = 'Claude Code', launchAgent: 'claude' | undefined = 'claude') {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId: WORKTREE_ID,
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...(launchAgent ? { launchAgent } : {})
  }
}

function makeStatusEntry(
  paneKey: string,
  state: AgentStatusEntry['state'],
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  const now = overrides.updatedAt ?? 10_000
  return {
    paneKey,
    worktreeId: WORKTREE_ID,
    agentType: 'claude',
    prompt: '',
    state,
    stateHistory: [],
    stateStartedAt: now,
    updatedAt: now,
    ...overrides
  }
}

function seedTabStore(options: {
  enabled: boolean
  statuses?: AgentStatusEntry[]
  tabs?: ReturnType<typeof makeTab>[]
  ptyIdsByTabId?: Record<string, string[]>
  runtimePaneTitlesByTabId?: Record<string, Record<number, string>>
  terminalLayoutsByTabId?: ReturnType<typeof useAppStore.getState>['terminalLayoutsByTabId']
  paneForegroundAgentByPaneKey?: ReturnType<
    typeof useAppStore.getState
  >['paneForegroundAgentByPaneKey']
}) {
  const current = useAppStore.getState()
  const baseSettings = current.settings ?? getDefaultSettings('/tmp')
  const nextSettings = {
    ...baseSettings,
    notifications: {
      ...getDefaultNotificationSettings(),
      ...baseSettings.notifications,
      notifyOnlyWhenTabAgentsDone: options.enabled
    }
  }

  useAppStore.setState({
    settings: nextSettings,
    tabsByWorktree: {
      [WORKTREE_ID]: options.tabs ?? [makeTab('tab-split'), makeTab('tab-other')]
    },
    ptyIdsByTabId: options.ptyIdsByTabId ?? {
      'tab-split': ['pty-tab-split'],
      'tab-other': ['pty-tab-other']
    },
    runtimePaneTitlesByTabId: options.runtimePaneTitlesByTabId ?? {},
    terminalLayoutsByTabId: options.terminalLayoutsByTabId ?? {},
    paneForegroundAgentByPaneKey: options.paneForegroundAgentByPaneKey ?? {}
  })

  for (const entry of options.statuses ?? []) {
    useAppStore.getState().setAgentStatus(entry.paneKey, entry)
  }
  return useAppStore.getState()
}

afterEach(() => {
  resetDeferredTabCompletionsForTest()
  useAppStore.getState().removeAgentStatus(TAB_SPLIT_PANE_A)
  useAppStore.getState().removeAgentStatus(TAB_SPLIT_PANE_B)
  useAppStore.getState().removeAgentStatus(TAB_SPLIT_PANE_C)
  useAppStore.getState().removeAgentStatus(OTHER_TAB_PANE)
  useAppStore.getState().removeAgentStatus(CHAT_PARENT_PANE)
  useAppStore.getState().removeAgentStatus(WORKER_CHILD_PANE)
  useAppStore.getState().removeAgentStatus(WORKER_GRANDCHILD_PANE)
  useAppStore.setState({ runtimeAgentOrchestrationByPaneKey: {} })
})

describe('shouldDeferTabCompletionNotification', () => {
  it('never defers when notifyOnlyWhenTabAgentsDone is disabled', () => {
    const state = seedTabStore({
      enabled: false,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'done'),
        makeStatusEntry(TAB_SPLIT_PANE_B, 'working')
      ]
    })

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: TAB_SPLIT_PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(false)
  })

  it('defers while another split pane in the SAME tab is still working or monitoring', () => {
    const state = seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'done'),
        makeStatusEntry(TAB_SPLIT_PANE_B, 'working', { workingMode: 'monitoring' })
      ]
    })

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: TAB_SPLIT_PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(true)
  })

  it('does NOT defer when only a different tab in the same workspace is still working', () => {
    const state = seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'done'),
        makeStatusEntry(TAB_SPLIT_PANE_B, 'done'),
        makeStatusEntry(OTHER_TAB_PANE, 'working')
      ]
    })

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: TAB_SPLIT_PANE_B,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(false)
  })

  it('defers when the completing pane is held open by live child/background work', () => {
    const state = seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'working', {
          mainAgent: { state: 'done', outcome: 'success', stateStartedAt: 10_000 }
        }),
        makeStatusEntry(TAB_SPLIT_PANE_B, 'done')
      ]
    })

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: TAB_SPLIT_PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(true)
  })

  it('always lets permission and input-needed prompts notify immediately', () => {
    const state = seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'waiting'),
        makeStatusEntry(TAB_SPLIT_PANE_B, 'working')
      ]
    })

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: TAB_SPLIT_PANE_A,
        source: 'agent-task-complete',
        agentState: 'waiting',
        now: 10_500
      })
    ).toBe(false)

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: TAB_SPLIT_PANE_A,
        source: 'agent-task-complete',
        agentState: 'blocked',
        now: 10_500
      })
    ).toBe(false)
  })

  it('recognizes a manually started sibling pane via paneForegroundAgentByPaneKey', () => {
    const state = seedTabStore({
      enabled: true,
      tabs: [makeTab('tab-split', 'zsh', undefined)],
      statuses: [makeStatusEntry(TAB_SPLIT_PANE_A, 'done')],
      runtimePaneTitlesByTabId: {
        'tab-split': {
          1: 'zsh',
          2: '⠋ Running build checks'
        }
      },
      terminalLayoutsByTabId: {
        'tab-split': {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', leafId: LEAF_A },
            second: { type: 'leaf', leafId: LEAF_B }
          },
          activeLeafId: LEAF_A,
          expandedLeafId: null
        }
      },
      paneForegroundAgentByPaneKey: {
        [TAB_SPLIT_PANE_B]: {
          agent: 'claude',
          agentEvidence: 'process-read',
          shellForeground: false
        }
      }
    })

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: TAB_SPLIT_PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(true)
  })

  it('defers a parent chat tab while cross-worktree orchestrated child or grandchild workers are still working', () => {
    const state = seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(CHAT_PARENT_PANE, 'done'),
        makeStatusEntry(WORKER_CHILD_PANE, 'done', {
          worktreeId: WORKER_WORKTREE_ID,
          orchestration: {
            taskId: 'task-1',
            dispatchId: 'dispatch-1',
            parentPaneKey: CHAT_PARENT_PANE,
            dispatchStatus: 'completed'
          }
        }),
        makeStatusEntry(WORKER_GRANDCHILD_PANE, 'working', {
          worktreeId: WORKER_WORKTREE_ID,
          orchestration: {
            taskId: 'task-2',
            dispatchId: 'dispatch-2',
            parentPaneKey: WORKER_CHILD_PANE,
            dispatchStatus: 'dispatched'
          }
        })
      ]
    })

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: CHAT_PARENT_PANE,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(true)

    useAppStore.getState().setAgentStatus(
      WORKER_GRANDCHILD_PANE,
      makeStatusEntry(WORKER_GRANDCHILD_PANE, 'done', {
        worktreeId: WORKER_WORKTREE_ID,
        orchestration: {
          taskId: 'task-2',
          dispatchId: 'dispatch-2',
          parentPaneKey: WORKER_CHILD_PANE,
          dispatchStatus: 'completed'
        }
      })
    )

    expect(
      shouldDeferTabCompletionNotification(useAppStore.getState(), {
        worktreeId: WORKTREE_ID,
        paneKey: CHAT_PARENT_PANE,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(false)
  })

  it('defers when an orchestrated child worker is parented to a sibling pane with no status row yet', () => {
    const state = seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'done'),
        makeStatusEntry(WORKER_CHILD_PANE, 'working', {
          worktreeId: WORKER_WORKTREE_ID,
          orchestration: {
            taskId: 'task-sibling-no-row',
            dispatchId: 'dispatch-sibling-no-row',
            parentPaneKey: TAB_SPLIT_PANE_B,
            dispatchStatus: 'dispatched'
          }
        })
      ],
      terminalLayoutsByTabId: {
        'tab-split': {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', leafId: LEAF_A },
            second: { type: 'leaf', leafId: LEAF_B }
          },
          activeLeafId: LEAF_A,
          expandedLeafId: null
        }
      }
    })

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: TAB_SPLIT_PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(true)
  })

  it('does not affect terminal-bell notifications', () => {
    const state = seedTabStore({
      enabled: true,
      statuses: [makeStatusEntry(TAB_SPLIT_PANE_B, 'working')]
    })

    expect(
      shouldDeferTabCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: TAB_SPLIT_PANE_A,
        source: 'terminal-bell',
        now: 10_500
      })
    ).toBe(false)
  })
})

describe('retainDeferredTabCompletion', () => {
  it('re-dispatches a deferred completion once the last sibling pane in the tab settles', () => {
    seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'done'),
        makeStatusEntry(TAB_SPLIT_PANE_B, 'working')
      ]
    })

    const retry = vi.fn(() => true)
    retainDeferredTabCompletion({
      worktreeId: WORKTREE_ID,
      paneKey: TAB_SPLIT_PANE_A,
      retry
    })
    expect(retry).not.toHaveBeenCalled()

    // Sibling pane in the same tab settles -> deferred completion replays automatically.
    useAppStore
      .getState()
      .setAgentStatus(TAB_SPLIT_PANE_B, makeStatusEntry(TAB_SPLIT_PANE_B, 'done'))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('falls back to an earlier deferred split completion when the newest split is rejected/closed', () => {
    seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'done'),
        makeStatusEntry(TAB_SPLIT_PANE_B, 'done'),
        makeStatusEntry(TAB_SPLIT_PANE_C, 'working')
      ]
    })

    const retryA = vi.fn(() => true)
    const retryBRejected = vi.fn(() => false)
    retainDeferredTabCompletion({
      worktreeId: WORKTREE_ID,
      paneKey: TAB_SPLIT_PANE_A,
      retry: retryA
    })
    retainDeferredTabCompletion({
      worktreeId: WORKTREE_ID,
      paneKey: TAB_SPLIT_PANE_B,
      retry: retryBRejected
    })

    useAppStore
      .getState()
      .setAgentStatus(TAB_SPLIT_PANE_C, makeStatusEntry(TAB_SPLIT_PANE_C, 'done'))

    expect(retryBRejected).toHaveBeenCalledTimes(1)
    expect(retryA).toHaveBeenCalledTimes(1)
  })

  it('re-dispatches a deferred native chat tab completion once its cross-worktree child worker finishes', () => {
    seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(CHAT_PARENT_PANE, 'done'),
        makeStatusEntry(WORKER_CHILD_PANE, 'working', {
          worktreeId: WORKER_WORKTREE_ID,
          orchestration: {
            taskId: 'task-1',
            dispatchId: 'dispatch-1',
            parentPaneKey: CHAT_PARENT_PANE,
            dispatchStatus: 'dispatched'
          }
        })
      ]
    })

    const retryChat = vi.fn(() => true)
    retainDeferredTabCompletion({
      worktreeId: WORKTREE_ID,
      paneKey: CHAT_PARENT_PANE,
      retry: retryChat
    })
    expect(retryChat).not.toHaveBeenCalled()

    useAppStore.getState().setAgentStatus(
      WORKER_CHILD_PANE,
      makeStatusEntry(WORKER_CHILD_PANE, 'done', {
        worktreeId: WORKER_WORKTREE_ID,
        orchestration: {
          taskId: 'task-1',
          dispatchId: 'dispatch-1',
          parentPaneKey: CHAT_PARENT_PANE,
          dispatchStatus: 'completed'
        }
      })
    )
    expect(retryChat).toHaveBeenCalledTimes(1)
  })

  it('retains a production chatPaneKey across store updates without a matching terminal tab', () => {
    seedTabStore({
      enabled: true,
      tabs: [],
      statuses: [
        makeStatusEntry(CHAT_PARENT_PANE, 'done'),
        makeStatusEntry(WORKER_CHILD_PANE, 'working', {
          worktreeId: WORKER_WORKTREE_ID,
          orchestration: {
            taskId: 'task-chat-key',
            dispatchId: 'dispatch-chat-key',
            parentPaneKey: CHAT_PARENT_PANE,
            dispatchStatus: 'dispatched'
          }
        })
      ]
    })

    const retryChat = vi.fn(() => true)
    retainDeferredTabCompletion({
      worktreeId: WORKTREE_ID,
      paneKey: CHAT_PARENT_PANE,
      retry: retryChat
    })
    // Trigger an unrelated store change while child still runs; chat entry must not be pruned as a missing terminal tab.
    useAppStore.setState({ runtimePaneTitlesByTabId: { unrelated: { 1: 'zsh' } } })
    expect(retryChat).not.toHaveBeenCalled()

    useAppStore.getState().setAgentStatus(
      WORKER_CHILD_PANE,
      makeStatusEntry(WORKER_CHILD_PANE, 'done', {
        worktreeId: WORKER_WORKTREE_ID,
        orchestration: {
          taskId: 'task-chat-key',
          dispatchId: 'dispatch-chat-key',
          parentPaneKey: CHAT_PARENT_PANE,
          dispatchStatus: 'completed'
        }
      })
    )
    expect(retryChat).toHaveBeenCalledTimes(1)
  })

  it('does not double-notify when cleared by another pane in the same tab', () => {
    seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'done'),
        makeStatusEntry(TAB_SPLIT_PANE_B, 'working')
      ]
    })

    const retry = vi.fn(() => true)
    retainDeferredTabCompletion({
      worktreeId: WORKTREE_ID,
      paneKey: TAB_SPLIT_PANE_A,
      retry
    })
    clearDeferredTabCompletionForPane(TAB_SPLIT_PANE_B)
    useAppStore
      .getState()
      .setAgentStatus(TAB_SPLIT_PANE_B, makeStatusEntry(TAB_SPLIT_PANE_B, 'done'))
    expect(retry).not.toHaveBeenCalled()
  })
})

describe('agent-completion hook observer with notifyOnlyWhenTabAgentsDone', () => {
  it('clears pending quiet-window timer on stamped working tail and fires on final combined done', () => {
    vi.useFakeTimers()
    try {
      const completions: string[] = []
      const coordinator = createAgentCompletionCoordinator({
        paneKey: TAB_SPLIT_PANE_A,
        statusLane: 'hook',
        getPtyId: () => 'pty-tab-split',
        shouldWaitForChildWorkBeforeCompletion: () => true,
        inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
        dispatchCompletion: (title) => {
          completions.push(title)
        },
        dispatchAttention: vi.fn(),
        isLive: () => true
      })

      // Turn 1 working -> unstamped done opens quiet-window timer.
      coordinator.observeHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 1_000
      })
      coordinator.observeHookStatus({
        agentType: 'claude',
        state: 'done',
        prompt: '',
        stateStartedAt: 1_500
      })
      // Stamped working arrives before quiet window expires -> must clear pending timer.
      coordinator.observeHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 1_600,
        turnCompletedAt: 2_000
      })
      vi.runAllTimers()
      expect(completions).toHaveLength(0)

      // Child/background work finishes -> combined done fires once.
      coordinator.observeHookStatus({
        agentType: 'claude',
        state: 'done',
        prompt: '',
        stateStartedAt: 3_000,
        turnCompletedAt: 2_000
      })
      vi.runAllTimers()
      expect(completions).toHaveLength(1)

      coordinator.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves deferred child completion across replay seeding', () => {
    vi.useFakeTimers()
    try {
      const completions: string[] = []
      const replayPaneKey = makePaneKey('tab-replay', LEAF_C)
      const coordinator = createAgentCompletionCoordinator({
        paneKey: replayPaneKey,
        statusLane: 'hook',
        getPtyId: () => 'pty-tab-replay',
        shouldWaitForChildWorkBeforeCompletion: () => true,
        inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
        dispatchCompletion: (title) => {
          completions.push(title)
        },
        dispatchAttention: vi.fn(),
        isLive: () => true
      })

      // Renderer reloads while child work is still live under a stamped working row.
      coordinator.seedHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 10_000,
        turnCompletedAt: 12_000
      })
      vi.runAllTimers()
      expect(completions).toHaveLength(0)

      // Child work settles after reload with the same turnCompletedAt -> still notifies.
      coordinator.observeHookStatus({
        agentType: 'claude',
        state: 'done',
        prompt: '',
        stateStartedAt: 13_000,
        turnCompletedAt: 12_000
      })
      vi.runAllTimers()
      expect(completions).toHaveLength(1)

      coordinator.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves recorded announcement state across replay even when the setting is toggled', () => {
    vi.useFakeTimers()
    try {
      const completions: string[] = []
      const toggledPaneKey = makePaneKey('tab-toggle', LEAF_D)
      let waitForChildren = true
      const makeCoord = () =>
        createAgentCompletionCoordinator({
          paneKey: toggledPaneKey,
          statusLane: 'hook',
          getPtyId: () => 'pty-tab-toggle',
          shouldWaitForChildWorkBeforeCompletion: () => waitForChildren,
          inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
          dispatchCompletion: (title) => {
            completions.push(title)
          },
          dispatchAttention: vi.fn(),
          isLive: () => true
        })

      // 1. Deferred under waitForChildren=true, then setting disabled before replay -> still fires on final done.
      const first = makeCoord()
      first.observeHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 20_000
      })
      first.observeHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 20_500,
        turnCompletedAt: 21_000
      })
      expect(completions).toHaveLength(0)
      first.dispose()

      waitForChildren = false
      const second = makeCoord()
      second.seedHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 20_500,
        turnCompletedAt: 21_000
      })
      second.observeHookStatus({
        agentType: 'claude',
        state: 'done',
        prompt: '',
        stateStartedAt: 22_000,
        turnCompletedAt: 21_000
      })
      vi.runAllTimers()
      expect(completions).toHaveLength(1)
      second.dispose()

      // 2. Already announced under waitForChildren=false, then setting enabled before replay -> does NOT re-announce.
      const third = makeCoord()
      third.observeHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 30_000
      })
      third.observeHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 30_500,
        turnCompletedAt: 31_000
      })
      vi.runAllTimers()
      expect(completions).toHaveLength(2)
      third.dispose()

      waitForChildren = true
      const fourth = makeCoord()
      fourth.seedHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 30_500,
        turnCompletedAt: 31_000
      })
      fourth.observeHookStatus({
        agentType: 'claude',
        state: 'done',
        prompt: '',
        stateStartedAt: 32_000,
        turnCompletedAt: 31_000
      })
      vi.runAllTimers()
      expect(completions).toHaveLength(2)
      fourth.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
