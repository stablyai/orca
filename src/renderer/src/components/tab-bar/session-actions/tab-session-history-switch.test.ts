import { describe, expect, it, vi } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import type { AgentStatusOrchestrationContext } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'

vi.mock('@/lib/agent-session/launch/routing/agent-session-launch-plan', () => ({
  structuredAgentSessionLaunchFeasible: () => true
}))

import { resolvePaneResumeInNewChatOffer } from './tab-session-history-switch'

const PANE_KEY = 'tab-1:leaf-1'
const WORKTREE_ID = 'wt-1'

function makeState(options: {
  rowOrchestration?: AgentStatusOrchestrationContext
  runtimeOrchestration?: AgentStatusOrchestrationContext
}): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AppState fields read by resolvePaneResumeInNewChatOffer and its helpers.
  return {
    repos: [
      { id: 'repo-1', path: '/repo', kind: 'git', displayName: 'repo', badgeColor: '', addedAt: 0 }
    ],
    worktreesByRepo: {
      'repo-1': [
        {
          id: WORKTREE_ID,
          repoId: 'repo-1',
          path: '/repo',
          branch: 'main',
          displayName: 'main',
          isMain: true
        }
      ]
    },
    folderWorkspaces: [],
    tabsByWorktree: {
      [WORKTREE_ID]: [
        { id: 'tab-1', worktreeId: WORKTREE_ID, title: 'Antigravity', ptyId: 'pty-1' }
      ]
    },
    terminalLayoutsByTabId: {
      'tab-1': {
        root: { type: 'leaf', id: 'leaf-1' },
        activeLeafId: 'leaf-1',
        ptyIdsByLeafId: { 'leaf-1': 'pty-1' }
      }
    },
    unifiedTabsByWorktree: {},
    agentStatusByPaneKey: acceptedAgentStatuses([
      [
        PANE_KEY,
        {
          paneKey: PANE_KEY,
          tabId: 'tab-1',
          worktreeId: WORKTREE_ID,
          state: 'working',
          prompt: 'Run task',
          updatedAt: 1,
          stateStartedAt: 1,
          stateHistory: [],
          agentType: 'antigravity',
          providerSession: { key: 'session_id', id: 'conv-1' },
          ...(options.rowOrchestration ? { orchestration: options.rowOrchestration } : {})
        }
      ]
    ]),
    agentConversationsByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {},
    runtimeAgentOrchestrationByPaneKey: options.runtimeOrchestration
      ? { [PANE_KEY]: options.runtimeOrchestration }
      : {},
    remoteAgentOrchestrationByHost: {},
    settings: null
  } as unknown as AppState
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local workspace offer check does not read remote runtime status entries.
const EMPTY_STATUSES = {} as RuntimeStatuses

describe('resolvePaneResumeInNewChatOffer', () => {
  it('offers Continue in chat for a non-worker terminal pane', () => {
    expect(
      resolvePaneResumeInNewChatOffer(makeState({}), EMPTY_STATUSES, {
        worktreeId: WORKTREE_ID,
        paneKey: PANE_KEY
      })
    ).toBe('available')
  })

  it.each<AgentStatusOrchestrationContext['dispatchStatus']>(['pending', 'dispatched', undefined])(
    'hides Continue in chat while a pane holds an active orchestration Dispatch (%s)',
    (dispatchStatus) => {
      const orchestration: AgentStatusOrchestrationContext = {
        taskId: 'task-1',
        dispatchId: 'dispatch-1',
        ...(dispatchStatus ? { dispatchStatus } : {})
      }
      expect(
        resolvePaneResumeInNewChatOffer(
          makeState({ runtimeOrchestration: orchestration }),
          EMPTY_STATUSES,
          { worktreeId: WORKTREE_ID, paneKey: PANE_KEY }
        )
      ).toBeNull()
    }
  )

  it('restores Continue in chat once the runtime marks the worker Dispatch settled', () => {
    expect(
      resolvePaneResumeInNewChatOffer(
        makeState({
          rowOrchestration: { taskId: 'task-1', dispatchId: 'dispatch-1' },
          runtimeOrchestration: {
            taskId: 'task-1',
            dispatchId: 'dispatch-1',
            dispatchStatus: 'completed'
          }
        }),
        EMPTY_STATUSES,
        { worktreeId: WORKTREE_ID, paneKey: PANE_KEY }
      )
    ).toBe('available')
  })
})
