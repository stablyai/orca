// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultNotificationSettings } from '../../../shared/notifications/notification-settings-defaults'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import { createAgentCompletionCoordinator } from '@/components/terminal-pane/agent-completion/agent-completion-coordinator'
import { shouldDeferTabCompletionNotification } from './tab-all-done-notification-gate'
import {
  clearDeferredTabCompletionForPane,
  resetDeferredTabCompletionsForTest,
  retainDeferredTabCompletion
} from './tab-deferred-completion-queue'

const WORKTREE_ID = 'repo-1::/tmp/wt-alpha'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const LEAF_C = '33333333-3333-4333-8333-333333333333'
const TAB_SPLIT_PANE_A = makePaneKey('tab-split', LEAF_A)
const TAB_SPLIT_PANE_B = makePaneKey('tab-split', LEAF_B)
const OTHER_TAB_PANE = makePaneKey('tab-other', LEAF_C)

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
  useAppStore.getState().removeAgentStatus(OTHER_TAB_PANE)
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

    const retry = vi.fn()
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

  it('does not double-notify when cleared by another pane in the same tab', () => {
    seedTabStore({
      enabled: true,
      statuses: [
        makeStatusEntry(TAB_SPLIT_PANE_A, 'done'),
        makeStatusEntry(TAB_SPLIT_PANE_B, 'working')
      ]
    })

    const retry = vi.fn()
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
})
