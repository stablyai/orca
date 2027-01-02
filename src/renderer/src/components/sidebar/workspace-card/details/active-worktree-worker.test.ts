import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import { findActiveDispatchedWorkerForWorktree } from './active-worktree-worker'

type ActiveWorkerState = Parameters<typeof findActiveDispatchedWorkerForWorktree>[0]

function makeStatusEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    paneKey: 'tab-worker:leaf-1',
    state: 'working',
    prompt: '',
    updatedAt: 1,
    stateStartedAt: 1,
    stateHistory: [],
    ...overrides
  }
}

function makeTerminalTab(id: string): AppState['tabsByWorktree'][string][number] {
  return {
    id,
    ptyId: null,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    worktreeId: 'wt-1',
    createdAt: 1
  }
}

function makeState(overrides: Partial<ActiveWorkerState> = {}): ActiveWorkerState {
  return {
    agentStatusByPaneKey: acceptedAgentStatuses(),
    runtimeAgentOrchestrationByPaneKey: {},
    tabsByWorktree: {},
    unifiedTabsByWorktree: {},
    ...overrides
  }
}

describe('findActiveDispatchedWorkerForWorktree', () => {
  it('marks only the worker worktree and never its parent coordinator worktree', () => {
    const state = makeState({
      runtimeAgentOrchestrationByPaneKey: {
        'tab-worker:leaf-1': {
          taskId: 'task-1',
          dispatchId: 'disp-1',
          dispatchStatus: 'dispatched',
          taskTitle: 'Implement checkout flow',
          parentPaneKey: 'tab-coord:leaf-0'
        }
      },
      tabsByWorktree: {
        'wt-coord': [makeTerminalTab('tab-coord')],
        'wt-worker': [makeTerminalTab('tab-worker')]
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        ['tab-worker:leaf-1', makeStatusEntry({ worktreeId: 'wt-worker' })]
      ])
    })

    // Coordinator worktree must NOT receive the Active worker badge.
    expect(
      findActiveDispatchedWorkerForWorktree(state, { id: 'wt-coord', hostId: 'local' })
    ).toBeNull()

    // Actual worker worktree receives the Active worker badge with task details.
    expect(
      findActiveDispatchedWorkerForWorktree(state, { id: 'wt-worker', hostId: 'local' })
    ).toEqual({
      count: 1,
      taskTitle: 'Implement checkout flow',
      displayName: undefined
    })
  })

  it('ignores restored lineage and settled dispatches, and isolates twins by executionHostId', () => {
    const state = makeState({
      runtimeAgentOrchestrationByPaneKey: {
        'tab-restored:leaf-1': {
          taskId: 'task-old',
          dispatchId: 'disp-old',
          restoredParentPaneKey: 'tab-coord:leaf-0',
          taskTitle: 'Old restored task'
        },
        'tab-done:leaf-1': {
          taskId: 'task-done',
          dispatchId: 'disp-done',
          dispatchStatus: 'completed',
          taskTitle: 'Finished task'
        },
        'tab-remote:leaf-1': {
          taskId: 'task-remote',
          dispatchId: 'disp-remote',
          dispatchStatus: 'dispatched',
          taskTitle: 'Remote worker'
        }
      },
      tabsByWorktree: {
        'wt-1': [makeTerminalTab('tab-restored'), makeTerminalTab('tab-done')],
        'wt-twin': [makeTerminalTab('tab-remote')]
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          'tab-remote:leaf-1',
          makeStatusEntry({
            worktreeId: 'wt-twin',
            mirroredFromHostId: 'runtime:env-remote'
          })
        ]
      ])
    })

    expect(findActiveDispatchedWorkerForWorktree(state, { id: 'wt-1', hostId: 'local' })).toBeNull()

    // Local twin must not pick up the remote host's active worker.
    expect(
      findActiveDispatchedWorkerForWorktree(state, { id: 'wt-twin', hostId: 'local' })
    ).toBeNull()

    // Remote twin matches its own host's worker.
    expect(
      findActiveDispatchedWorkerForWorktree(state, {
        id: 'wt-twin',
        hostId: 'runtime:env-remote'
      })
    ).toEqual({
      count: 1,
      taskTitle: 'Remote worker',
      displayName: undefined
    })
  })
})
