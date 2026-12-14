import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  observeAgentHookCompletionForNotification,
  resetAgentHookCompletionNotificationCoordinators
} from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  ENV,
  HOST_SURFACE_ID,
  LEAF_ID,
  NOW,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { decideWebSessionTabsSnapshot } from '../tracking/tracking-decisions'
import { createWebSessionTabsSnapshotPatch } from './snapshot-api'
import { applyWebSessionTabsStorePatch } from './store-patch'

vi.mock(
  '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications',
  {
    spy: true
  }
)

const HOST_TAB_ID = 'host-tab-1'
const PANE_KEY = `${toWebTerminalSurfaceTabId(HOST_TAB_ID)}:${LEAF_ID}`

function publish(version: number, overrides: Partial<AgentStatusEntry>): void {
  const snapshot = makeSnapshot(
    [
      {
        type: 'terminal',
        id: HOST_SURFACE_ID,
        title: 'Claude Code',
        parentTabId: HOST_TAB_ID,
        leafId: LEAF_ID,
        isActive: true,
        status: 'ready',
        terminal: 'term-session',
        agentStatus: {
          state: 'working',
          prompt: 'Check the workspace',
          agentType: 'claude',
          paneKey: `${HOST_TAB_ID}:${LEAF_ID}`,
          worktreeId: WT,
          providerSession: { key: 'session_id', id: 'current' },
          stateStartedAt: NOW,
          turnStartedAt: NOW,
          updatedAt: NOW,
          stateHistory: [],
          ...overrides
        }
      }
    ],
    { snapshotVersion: version }
  )
  const decision = decideWebSessionTabsSnapshot(snapshot, ENV)
  if (decision.apply) {
    applyWebSessionTabsStorePatch(
      createWebSessionTabsSnapshotPatch(snapshot, ENV),
      { frames: [{ environmentId: ENV, worktreeId: WT, source: snapshot, decision }] },
      snapshot,
      true
    )
  }
}

function completionStates() {
  return vi
    .mocked(observeAgentHookCompletionForNotification)
    .mock.calls.map(([event]) => event.payload.state)
}

beforeEach(() => {
  resetAgentHookCompletionNotificationCoordinators()
  resetWebSessionTabsSyncTestState()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    worktreesByRepo: {
      repo: [makeWorktree({ id: WT, repoId: 'repo', hostId: toRuntimeExecutionHostId(ENV) })]
    }
  })
  vi.clearAllMocks()
})

it.each([
  { host: 'legacy', latestMessageAt: undefined, fallbackMessageAt: NOW },
  { host: 'explicit', latestMessageAt: NOW + 1, fallbackMessageAt: undefined }
])(
  'observes one completion for the $host message clock',
  ({ latestMessageAt, fallbackMessageAt }) => {
    publish(1, { latestMessageAt })
    const done = {
      state: 'done' as const,
      stateStartedAt: NOW + 10,
      updatedAt: NOW + 10,
      latestMessageAt
    }
    publish(2, done)
    const accepted = useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)

    expect(accepted).toMatchObject({ state: 'done', latestMessageAt, fallbackMessageAt })
    publish(2, done)
    publish(3, done)
    expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)).toBe(accepted)
    expect(completionStates()).toEqual(['working', 'done'])
  }
)

it.each(['current', 'previous'])(
  'does not observe a stale completion from session %s',
  (sessionId) => {
    publish(1, {})
    publish(2, {
      state: 'done',
      providerSession: { key: 'session_id', id: sessionId },
      stateStartedAt: NOW - 20,
      turnStartedAt: NOW - 30,
      updatedAt: NOW - 20
    })
    expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)).toMatchObject({
      state: 'working',
      providerSession: { id: 'current' },
      fallbackMessageAt: NOW
    })
    expect(completionStates()).not.toContain('done')
  }
)
