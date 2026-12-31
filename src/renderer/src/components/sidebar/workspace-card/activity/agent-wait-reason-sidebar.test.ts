import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { agentListStatusNeedsYou } from '#shared/agent-status/presentation/agent-list-status'
import { resolveAgentWaitReasonDisplay } from '#shared/agent-status/wait-reason/agent-wait-reason-presentation'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { useAppStore } from '@/store/index'
import { buildSlotAgentSignals } from '../slots/worktree-card-slot-agent-signals'
import type { SidebarThread } from '../../threads/thread-record'
import { threadMark } from '../../threads/unified/thread-mark'
import { threadWaitReason } from '../../threads/unified/thread-row-facts'
import { getCompactAgentStatus } from './worktree-card-compact-agent-row'

function makeAgentRow(
  paneKey: string,
  entryOverrides: Partial<AgentStatusEntry>
): DashboardAgentRow {
  const entry: AgentStatusEntry = {
    state: 'working',
    prompt: 'Session title',
    updatedAt: 20_000,
    stateStartedAt: 19_000,
    paneKey,
    worktreeId: 'wt-1',
    tabId: paneKey.split(':')[0],
    agentType: 'claude',
    stateHistory: [],
    ...entryOverrides
  }
  return {
    paneKey,
    agentType: 'claude',
    state: entry.state,
    startedAt: entry.stateStartedAt,
    entry,
    tab: {
      id: entry.tabId ?? 'tab-1',
      ptyId: null,
      worktreeId: 'wt-1',
      title: entry.prompt,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 10_000
    }
  }
}

function makeSidebarThread(row: DashboardAgentRow): SidebarThread {
  const liveState =
    row.state === 'working' || row.state === 'waiting' || row.state === 'blocked' ? row.state : null
  return {
    paneKey: row.paneKey,
    paneTitle: row.entry.prompt,
    worktree: {
      id: 'wt-1',
      repoId: 'repo-1',
      path: '/repo/wt-1',
      head: 'abc1234',
      branch: 'feat/demo',
      isBare: false,
      isMainWorktree: false,
      displayName: 'demo',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 20_000
    },
    repo: {
      id: 'repo-1',
      path: '/repo',
      displayName: 'orca',
      badgeColor: '#3b82f6',
      addedAt: 1_000
    },
    tab: row.tab,
    agentType: row.agentType,
    currentAgentState: liveState,
    currentAgentEntry: liveState ? row.entry : null,
    paneEntry: row.entry,
    responsePreview: '',
    latestTimestamp: row.entry.updatedAt,
    latestEvent: null,
    events: [],
    unread: false
  }
}

describe('sidebar wait reason presentation and Needs You isolation', () => {
  afterEach(() => {
    useAppStore.getState().removeAgentStatus('tab-wait:a')
    useAppStore.getState().removeAgentStatus('tab-wait:b')
  })

  it('patches only waitReason per pane in the renderer store without disturbing state, timing, or sibling panes', () => {
    const store = useAppStore.getState()
    store.setAgentStatus(
      'tab-wait:a',
      { state: 'working', prompt: 'Agent A', agentType: 'claude' },
      'Agent A',
      { updatedAt: 10_000, stateStartedAt: 9_000 },
      { tabId: 'tab-wait', worktreeId: 'wt-shared' }
    )
    store.setAgentStatus(
      'tab-wait:b',
      { state: 'working', prompt: 'Agent B', agentType: 'codex' },
      'Agent B',
      { updatedAt: 10_500, stateStartedAt: 9_500 },
      { tabId: 'tab-wait', worktreeId: 'wt-shared' }
    )

    const beforeA = useAppStore.getState().agentStatusByPaneKey.get('tab-wait:a')!
    const beforeB = useAppStore.getState().agentStatusByPaneKey.get('tab-wait:b')!

    expect(useAppStore.getState().setAgentWaitReason('tab-wait:a', 'Waiting on CI')).toBe(true)
    expect(useAppStore.getState().setAgentWaitReason('tab-wait:b', 'Waiting on review')).toBe(true)

    const afterA = useAppStore.getState().agentStatusByPaneKey.get('tab-wait:a')!
    const afterB = useAppStore.getState().agentStatusByPaneKey.get('tab-wait:b')!

    expect(afterA.waitReason).toBe('Waiting on CI')
    expect(afterB.waitReason).toBe('Waiting on review')
    expect(afterA.state).toBe(beforeA.state)
    expect(afterA.stateStartedAt).toBe(beforeA.stateStartedAt)
    expect(afterA.updatedAt).toBe(beforeA.updatedAt)
    expect(afterA.stateHistory).toBe(beforeA.stateHistory)
    expect(afterB.state).toBe(beforeB.state)

    // Clearing one pane leaves sibling pane's wait reason intact.
    expect(useAppStore.getState().setAgentWaitReason('tab-wait:a', null)).toBe(true)
    expect(
      useAppStore.getState().agentStatusByPaneKey.get('tab-wait:a')?.waitReason
    ).toBeUndefined()
    expect(useAppStore.getState().agentStatusByPaneKey.get('tab-wait:b')?.waitReason).toBe(
      'Waiting on review'
    )
  })

  it('distinguishes two external-wait agents from one agent asking for approval side by side in the same workspace', () => {
    const agentA = makeAgentRow('tab-1:leaf-a', {
      prompt: 'Fix auth integration tests',
      state: 'working',
      toolName: 'Bash',
      toolInput: 'gh pr checks --watch',
      waitReason: 'Waiting on CI'
    })
    const agentB = makeAgentRow('tab-1:leaf-b', {
      prompt: 'Refactor sidebar layout',
      state: 'working',
      waitReason: 'Waiting on review'
    })
    const agentC = makeAgentRow('tab-1:leaf-c', {
      prompt: 'Run database migration',
      state: 'blocked',
      waitReason: 'Waiting on CI'
    })

    // 1. Slot signals: A and B are calm working, ONLY C is Needs You
    const signals = buildSlotAgentSignals([agentA, agentB, agentC], [false, false, false])
    expect(signals.lines.map((line) => line.signal.kind)).toEqual(['working', 'working', 'needs'])

    // 2. Inline wait reason display: A and B keep independent wait reasons, C suppresses wait reason
    expect(
      resolveAgentWaitReasonDisplay({
        entry: agentA.entry,
        state: agentA.state,
        presentation: resolveRowProgramStatus(agentA).presentation
      })
    ).toBe('Waiting on CI')
    expect(
      resolveAgentWaitReasonDisplay({
        entry: agentB.entry,
        state: agentB.state,
        presentation: resolveRowProgramStatus(agentB).presentation
      })
    ).toBe('Waiting on review')
    expect(
      resolveAgentWaitReasonDisplay({
        entry: agentC.entry,
        state: agentC.state,
        presentation: resolveRowProgramStatus(agentC).presentation
      })
    ).toBeNull()

    // 3. Compact status surfaces A and B's wait reason (not overwritten by Bash tool preview)
    expect(getCompactAgentStatus(agentA, 21_000)).toBe('Waiting on CI')
    expect(getCompactAgentStatus(agentB, 21_000)).toBe('Waiting on review')

    // 4. Unified sidebar thread facts: A and B show inline wait reasons calmly; C stands out as Needs You
    const threadA = makeSidebarThread(agentA)
    const threadB = makeSidebarThread(agentB)
    const threadC = makeSidebarThread(agentC)

    const markA = threadMark(threadA)
    const markB = threadMark(threadB)
    const markC = threadMark(threadC)

    expect(markA).toBe('working')
    expect(markB).toBe('working')
    expect(markC).toBe('blocked')
    expect(agentListStatusNeedsYou('working')).toBe(false)
    expect(agentListStatusNeedsYou('blocked')).toBe(true)

    expect(threadWaitReason(threadA, false, undefined, markA)).toBe('Waiting on CI')
    expect(threadWaitReason(threadB, false, undefined, markB)).toBe('Waiting on review')
    expect(threadWaitReason(threadC, false, undefined, markC)).toBeNull()
  })

  it('suppresses wait reason on archived, snoozed, closed, or waiting-worker unified threads', () => {
    const agent = makeAgentRow('tab-1:leaf-a', {
      prompt: 'Coordinate release',
      state: 'working',
      waitReason: 'Waiting on CI'
    })
    const thread = makeSidebarThread(agent)
    expect(threadWaitReason(thread, true, undefined, 'working')).toBeNull()
    expect(threadWaitReason(thread, false, 'snoozed', 'working')).toBeNull()
    expect(
      threadWaitReason({ ...thread, waitingWorkers: [thread] }, false, undefined, 'waiting')
    ).toBeNull()
  })
})
