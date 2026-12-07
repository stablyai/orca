// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultNotificationSettings } from '../../../shared/notifications/notification-settings-defaults'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import { createAgentCompletionCoordinator } from '@/components/terminal-pane/agent-completion/agent-completion-coordinator'
import { shouldDeferWorkspaceCompletionNotification } from './workspace-all-done-notification-gate'

const WORKTREE_ID = 'repo-1::/tmp/wt-alpha'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const PANE_A = makePaneKey('tab-a', LEAF_A)
const PANE_B = makePaneKey('tab-b', LEAF_B)

function makeTab(id: string, title = 'Claude Code') {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId: WORKTREE_ID,
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    launchAgent: 'claude' as const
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

function seedWorkspaceStore(options: {
  enabled: boolean
  statuses?: AgentStatusEntry[]
  tabs?: ReturnType<typeof makeTab>[]
  ptyIdsByTabId?: Record<string, string[]>
  runtimePaneTitlesByTabId?: Record<string, Record<number, string>>
}) {
  const current = useAppStore.getState()
  const baseSettings = current.settings ?? getDefaultSettings('/tmp')
  const nextSettings = {
    ...baseSettings,
    notifications: {
      ...getDefaultNotificationSettings(),
      ...baseSettings.notifications,
      notifyOnlyWhenWorkspaceAgentsDone: options.enabled
    }
  }

  useAppStore.setState({
    settings: nextSettings,
    tabsByWorktree: {
      [WORKTREE_ID]: options.tabs ?? [makeTab('tab-a'), makeTab('tab-b')]
    },
    ptyIdsByTabId: options.ptyIdsByTabId ?? {
      'tab-a': ['pty-tab-a'],
      'tab-b': ['pty-tab-b']
    },
    runtimePaneTitlesByTabId: options.runtimePaneTitlesByTabId ?? {}
  })

  for (const entry of options.statuses ?? []) {
    useAppStore.getState().setAgentStatus(entry.paneKey, entry)
  }
  return useAppStore.getState()
}

afterEach(() => {
  useAppStore.getState().removeAgentStatus(PANE_A)
  useAppStore.getState().removeAgentStatus(PANE_B)
})

describe('shouldDeferWorkspaceCompletionNotification', () => {
  it('never defers when notifyOnlyWhenWorkspaceAgentsDone is disabled', () => {
    const state = seedWorkspaceStore({
      enabled: false,
      statuses: [makeStatusEntry(PANE_A, 'done'), makeStatusEntry(PANE_B, 'working')]
    })

    expect(
      shouldDeferWorkspaceCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(false)
  })

  it('defers completion while another agent in the same workspace is still working or monitoring', () => {
    const state = seedWorkspaceStore({
      enabled: true,
      statuses: [
        makeStatusEntry(PANE_A, 'done'),
        makeStatusEntry(PANE_B, 'working', { workingMode: 'monitoring' })
      ]
    })

    expect(
      shouldDeferWorkspaceCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(true)
  })

  it('allows completion once every agent in the workspace is done', () => {
    const state = seedWorkspaceStore({
      enabled: true,
      statuses: [makeStatusEntry(PANE_A, 'done'), makeStatusEntry(PANE_B, 'done')]
    })

    expect(
      shouldDeferWorkspaceCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_B,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(false)
  })

  it('defers when the completing pane is still held open by live child work', () => {
    const state = seedWorkspaceStore({
      enabled: true,
      statuses: [
        makeStatusEntry(PANE_A, 'working', {
          mainAgent: { state: 'done', outcome: 'success', stateStartedAt: 10_000 }
        }),
        makeStatusEntry(PANE_B, 'done')
      ]
    })

    expect(
      shouldDeferWorkspaceCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(true)
  })

  it('does not defer if only the completing pane row has not projected to done yet', () => {
    const state = seedWorkspaceStore({
      enabled: true,
      statuses: [makeStatusEntry(PANE_A, 'working'), makeStatusEntry(PANE_B, 'done')]
    })

    expect(
      shouldDeferWorkspaceCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(false)
  })

  it('always lets permission and input-needed prompts notify immediately', () => {
    const state = seedWorkspaceStore({
      enabled: true,
      statuses: [makeStatusEntry(PANE_A, 'waiting'), makeStatusEntry(PANE_B, 'working')]
    })

    expect(
      shouldDeferWorkspaceCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_A,
        source: 'agent-task-complete',
        agentState: 'waiting',
        now: 10_500
      })
    ).toBe(false)

    expect(
      shouldDeferWorkspaceCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_A,
        source: 'agent-task-complete',
        agentState: 'blocked',
        now: 10_500
      })
    ).toBe(false)
  })

  it('defers when a sibling terminal tab without hooks still shows a working spinner title', () => {
    const state = seedWorkspaceStore({
      enabled: true,
      tabs: [makeTab('tab-a', 'Claude Code'), makeTab('tab-b', '⠋ Claude Code')],
      statuses: [makeStatusEntry(PANE_A, 'done')]
    })

    expect(
      shouldDeferWorkspaceCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_A,
        source: 'agent-task-complete',
        agentState: 'done',
        now: 10_500
      })
    ).toBe(true)
  })

  it('does not affect terminal-bell notifications', () => {
    const state = seedWorkspaceStore({
      enabled: true,
      statuses: [makeStatusEntry(PANE_B, 'working')]
    })

    expect(
      shouldDeferWorkspaceCompletionNotification(state, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_A,
        source: 'terminal-bell',
        now: 10_500
      })
    ).toBe(false)
  })
})

describe('agent-completion hook observer with notifyOnlyWhenWorkspaceAgentsDone', () => {
  it('waits for combined done instead of firing early on stamped working tail', () => {
    vi.useFakeTimers()
    try {
      const completions: string[] = []
      const coordinator = createAgentCompletionCoordinator({
        paneKey: PANE_A,
        statusLane: 'hook',
        getPtyId: () => 'pty-tab-a',
        shouldWaitForChildWorkBeforeCompletion: () => true,
        inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
        dispatchCompletion: (title) => {
          completions.push(title)
          return true
        },
        dispatchAttention: vi.fn(),
        isLive: () => true
      })

      // Main agent starts working.
      coordinator.observeHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 1_000
      })
      // Main agent turn completes while child/background work keeps state === 'working'.
      coordinator.observeHookStatus({
        agentType: 'claude',
        state: 'working',
        prompt: '',
        stateStartedAt: 1_000,
        turnCompletedAt: 2_000
      })
      vi.runAllTimers()
      expect(completions).toHaveLength(0)

      // Child/background work finishes and the combined row settles to 'done'.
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
})
