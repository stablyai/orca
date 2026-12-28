import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { selectWorktreeCompletedState } from './use-worktree-activity-status'
import { worktreeLineMark } from '../surface/WorktreeCardLineEnd'
import type { TitleStatus } from '../surface/worktree-card-title-status'
import type { AppState } from '@/store/types'

const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function makeEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  const now = Date.now()
  return {
    state: 'done',
    prompt: 'Do task',
    updatedAt: now - 1_000,
    stateStartedAt: now - 5_000,
    paneKey: `tab-1:${LEAF_1}`,
    tabId: 'tab-1',
    worktreeId: 'repo-1::/ws/wt-1',
    stateHistory: [],
    ...overrides
  }
}

function makeAppState(entries: readonly AgentStatusEntry[]): AppState {
  const map = new Map<string, AgentStatusEntry>()
  for (const entry of entries) {
    map.set(entry.paneKey, entry)
  }
  const projection = new AgentStatusProjection()
  const agentStatusByPaneKey = new AcceptedAgentStatuses(map, projection)
  const initial = useAppStore.getInitialState()
  const base: AppState = {
    ...initial,
    agentStatusByPaneKey,
    tabsByWorktree: {
      'repo-1::/ws/wt-1': [
        {
          id: 'tab-1',
          ptyId: 'pty-1',
          worktreeId: 'repo-1::/ws/wt-1',
          title: 'codex',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    },
    ptyIdsByTabId: { 'tab-1': ['pty-1'] }
  }

  const prepared = projection.prepare(
    base,
    entries.map((entry) => ({ paneKey: entry.paneKey, previous: undefined, current: entry })),
    [],
    true
  )
  prepared.commit()
  return base
}

function makeTitleStatus(overrides: Partial<TitleStatus> = {}): TitleStatus {
  return {
    v2: true,
    showStatus: true,
    offline: false,
    sleeping: false,
    vmState: null,
    vmFailure: null,
    exceptions: [],
    unread: false,
    pendingBrowserPrompt: false,
    lineageStatus: null,
    liveWork: null,
    ownAttention: null,
    completed: false,
    at: null,
    resolveTargets: () => [],
    agentRows: [],
    slotAgentSignals: {
      rootRows: [],
      childrenByParentPaneKey: new Map(),
      rootCount: 0,
      lines: [],
      allSignals: []
    },
    ...overrides
  }
}

describe('sidebar completed-worktree projection', () => {
  it('marks a quiet child worktree with a settled completed worker as completed, while keeping open-PR, main, and idle worktrees parked', () => {
    const completedState = makeAppState([
      makeEntry({
        state: 'done',
        orchestration: { taskId: 'task_1', dispatchId: 'ctx_1', dispatchStatus: 'completed' }
      })
    ])

    expect(
      selectWorktreeCompletedState(completedState, 'repo-1::/ws/wt-1', {
        isMainWorktree: false,
        linkedPrState: 'merged'
      })
    ).toBe(true)

    expect(
      selectWorktreeCompletedState(completedState, 'repo-1::/ws/wt-1', {
        isMainWorktree: false,
        linkedPrState: 'open'
      })
    ).toBe(false)

    expect(
      selectWorktreeCompletedState(completedState, 'repo-1::/ws/wt-1', {
        isMainWorktree: true,
        linkedPrState: null
      })
    ).toBe(false)

    const idleState = makeAppState([makeEntry({ state: 'done', orchestration: undefined })])
    expect(
      selectWorktreeCompletedState(idleState, 'repo-1::/ws/wt-1', {
        isMainWorktree: false,
        linkedPrState: null
      })
    ).toBe(false)

    const unsettledState = makeAppState([
      makeEntry({
        paneKey: `tab-1:${LEAF_1}`,
        state: 'done',
        orchestration: { taskId: 'task_1', dispatchId: 'ctx_1', dispatchStatus: 'completed' }
      }),
      makeEntry({
        paneKey: `tab-1:${LEAF_2}`,
        state: 'done',
        orchestration: { taskId: 'task_2', dispatchId: 'ctx_2', dispatchStatus: 'dispatched' }
      })
    ])
    expect(
      selectWorktreeCompletedState(unsettledState, 'repo-1::/ws/wt-1', {
        isMainWorktree: false,
        linkedPrState: null
      })
    ).toBe(false)
  })

  it('surfaces completed mark on one-line cards only when no urgent or live mark outranks it', () => {
    expect(worktreeLineMark(makeTitleStatus({ completed: true }))).toBe('completed')
    expect(worktreeLineMark(makeTitleStatus({ completed: false }))).toBeNull()
    expect(worktreeLineMark(makeTitleStatus({ completed: true, liveWork: 'working' }))).toBe(
      'working'
    )
    expect(worktreeLineMark(makeTitleStatus({ completed: true, ownAttention: 'needs' }))).toBe(
      'permission'
    )
    expect(worktreeLineMark(makeTitleStatus({ completed: true, ownAttention: 'failed' }))).toBe(
      'failed'
    )
  })
})
