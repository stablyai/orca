import { describe, expect, it } from 'vitest'
import type {
  AgentStatusEntry,
  AgentStatusState
} from '#shared/agent-status/contracts/agent-status-types'
import type { Repo } from '#shared/repository/repo-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '#shared/worktree/types'
import { EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT } from '#shared/workspace-view/workspace-creator-visibility'
import { classifyChildAgents } from '../threads/activity-thread-child-agent'
import type { ActivityLiveAgentState, AgentPaneThread } from '../threads/activity-thread-types'
import { partitionVisibleActivityThreads } from '../threads/use-agent-pane-threads'
import { filterThreadsByActivityScope } from './activity-scope-filter'
import { planClearCompletedActivity } from './activity-clear-completed'

function makeRepo(id: string): Repo {
  return {
    id,
    path: `/tmp/${id}`,
    displayName: id,
    badgeColor: '#8b5cf6',
    addedAt: 1,
    kind: 'git',
    executionHostId: 'local'
  }
}

function makeWorktree(repoId: string): Worktree {
  return {
    id: `${repoId}::/tmp/${repoId}`,
    repoId,
    path: `/tmp/${repoId}`,
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    displayName: repoId,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100
  }
}

const REPO_A = makeRepo('repo-a')
const REPO_B = makeRepo('repo-b')
const WORKTREE_A = makeWorktree(REPO_A.id)
const WORKTREE_B = makeWorktree(REPO_B.id)

function makeThread(options: {
  paneKey: string
  paneTitle?: string
  repo?: Repo
  worktree?: Worktree
  state?: AgentStatusState
  currentAgentState?: ActivityLiveAgentState | null
  parentPaneKey?: string
  timestamp?: number
  unread?: boolean
}): AgentPaneThread {
  const {
    paneKey,
    paneTitle = paneKey,
    repo = REPO_A,
    worktree = repo.id === REPO_B.id ? WORKTREE_B : WORKTREE_A,
    state = 'done',
    currentAgentState = null,
    parentPaneKey,
    timestamp = 100,
    unread = false
  } = options
  const tab: TerminalTab = {
    id: `tab-${paneKey}`,
    ptyId: null,
    worktreeId: worktree.id,
    title: paneTitle,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const entry: AgentStatusEntry = {
    paneKey,
    state,
    prompt: paneTitle,
    updatedAt: timestamp,
    stateStartedAt: timestamp,
    stateHistory: [],
    ...(parentPaneKey
      ? {
          orchestration: {
            taskId: `task-${paneKey}`,
            dispatchId: `dispatch-${paneKey}`,
            parentPaneKey
          }
        }
      : {})
  }
  const event = {
    id: `evt-${paneKey}`,
    state,
    timestamp,
    observedAt: timestamp,
    worktree,
    repo,
    entry,
    tab,
    agentType: 'claude' as const,
    agentAlive: currentAgentState !== null,
    unread
  }
  return {
    paneKey,
    paneTitle,
    worktree,
    repo,
    tab,
    agentType: 'claude',
    currentAgentState,
    currentAgentEntry: currentAgentState ? entry : null,
    paneEntry: entry,
    responsePreview: '',
    latestTimestamp: timestamp,
    latestEvent: event,
    events: [event],
    unread
  }
}

describe('planClearCompletedActivity hidden child cascading', () => {
  it('cascades through nested hidden completed descendants while sparing active, unverifiable, and un-cleared branches', () => {
    const parent = makeThread({ paneKey: 'parent', timestamp: 100 })
    const child = makeThread({ paneKey: 'child', parentPaneKey: 'parent', timestamp: 200 })
    const grandchild = makeThread({ paneKey: 'grandchild', parentPaneKey: 'child', timestamp: 650 })
    const workingChild = makeThread({
      paneKey: 'working-child',
      state: 'working',
      currentAgentState: 'working',
      parentPaneKey: 'parent',
      timestamp: 200
    })
    const workingGrandchild = makeThread({
      paneKey: 'working-grandchild',
      parentPaneKey: 'working-child',
      timestamp: 180
    })
    const unverifiableChild = makeThread({
      paneKey: 'unverifiable-child',
      currentAgentState: 'unverifiable',
      parentPaneKey: 'parent',
      timestamp: 120
    })
    const unverifiableGrandchild = makeThread({
      paneKey: 'unverifiable-grandchild',
      parentPaneKey: 'unverifiable-child',
      timestamp: 130
    })
    const runningParent = makeThread({
      paneKey: 'running-parent',
      state: 'working',
      currentAgentState: 'working',
      timestamp: 130
    })
    const runningParentChild = makeThread({
      paneKey: 'running-parent-child',
      parentPaneKey: 'running-parent',
      timestamp: 110
    })
    // Order descendants before ancestors to verify cascade does not depend on input order.
    const allThreads = [
      grandchild,
      child,
      parent,
      workingGrandchild,
      workingChild,
      unverifiableGrandchild,
      unverifiableChild,
      runningParentChild,
      runningParent
    ]
    const { hidden, parentPaneKeyByChild } = classifyChildAgents(allThreads)
    const { visibleThreads, hiddenChildCandidates } = partitionVisibleActivityThreads({
      scopeVisibleThreads: allThreads,
      readFilter: 'all',
      query: '',
      effectiveSelectedPaneKey: null,
      showChildAgents: false,
      hiddenChildAgentPaneKeys: hidden
    })

    const plan = planClearCompletedActivity(
      visibleThreads,
      { activityClearedAtByPaneKey: { parent: 50, grandchild: 70 } },
      500,
      undefined,
      { hiddenCandidates: hiddenChildCandidates, parentPaneKeyByChild }
    )

    expect(plan).toEqual({
      cutoffPatch: { parent: 500, child: 500, grandchild: 650 },
      restorePatch: { parent: 50, child: null, grandchild: 70 },
      clearedThreadCount: 1
    })
  })

  it('cascades only hidden descendants matching active repo, unread, and search filters', () => {
    const parentA = makeThread({
      paneKey: 'parent-a',
      paneTitle: 'alpha-parent',
      repo: REPO_A,
      unread: true
    })
    const matchingChildA = makeThread({
      paneKey: 'child-a-match',
      paneTitle: 'alpha-worker',
      repo: REPO_A,
      parentPaneKey: 'parent-a',
      unread: true
    })
    const otherRepoChild = makeThread({
      paneKey: 'child-b-other-repo',
      paneTitle: 'alpha-other-repo',
      repo: REPO_B,
      parentPaneKey: 'parent-a',
      unread: true
    })
    const readChildA = makeThread({
      paneKey: 'child-a-read',
      paneTitle: 'alpha-read',
      repo: REPO_A,
      parentPaneKey: 'parent-a',
      unread: false
    })
    const unreadUnderReadChild = makeThread({
      paneKey: 'grandchild-under-read',
      paneTitle: 'alpha-under-read',
      repo: REPO_A,
      parentPaneKey: 'child-a-read',
      unread: true
    })
    const searchMismatchChild = makeThread({
      paneKey: 'child-a-beta',
      paneTitle: 'beta-worker',
      repo: REPO_A,
      parentPaneKey: 'parent-a',
      unread: true
    })
    const scopedOutParentB = makeThread({
      paneKey: 'parent-b',
      paneTitle: 'alpha-parent-b',
      repo: REPO_B,
      unread: true
    })
    const childUnderScopedOutParent = makeThread({
      paneKey: 'child-a-under-b',
      paneTitle: 'alpha-child-of-b',
      repo: REPO_A,
      parentPaneKey: 'parent-b',
      unread: true
    })
    const allThreads = [
      parentA,
      matchingChildA,
      otherRepoChild,
      readChildA,
      unreadUnderReadChild,
      searchMismatchChild,
      scopedOutParentB,
      childUnderScopedOutParent
    ]
    const { hidden, parentPaneKeyByChild } = classifyChildAgents(allThreads)
    const { threads: scopeVisibleThreads } = filterThreadsByActivityScope({
      threads: allThreads,
      scope: {
        visibleHostIds: null,
        filterRepoIds: [REPO_A.id],
        defaultHostId: 'local',
        hideWorkspacesFromOtherDevices: false,
        pairedDeviceIdsByEnvironment: EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
        hideAutomationGeneratedWorkspaces: false,
        hideCliCreatedWorkspaces: false
      },
      exemptPaneKey: null
    })
    const { visibleThreads, hiddenChildCandidates } = partitionVisibleActivityThreads({
      scopeVisibleThreads,
      readFilter: 'unread',
      query: 'alpha',
      effectiveSelectedPaneKey: null,
      showChildAgents: false,
      hiddenChildAgentPaneKeys: hidden
    })

    const plan = planClearCompletedActivity(
      visibleThreads,
      { activityClearedAtByPaneKey: {} },
      500,
      undefined,
      { hiddenCandidates: hiddenChildCandidates, parentPaneKeyByChild }
    )

    expect(plan).toEqual({
      cutoffPatch: { 'parent-a': 500, 'child-a-match': 500 },
      restorePatch: { 'parent-a': null, 'child-a-match': null },
      clearedThreadCount: 1
    })
  })

  it('cascades cleared descendants while terminating cleanly on cyclic lineage edges', () => {
    const parent = makeThread({ paneKey: 'parent', timestamp: 100 })
    const child = makeThread({ paneKey: 'child', timestamp: 110 })
    const cycleA = makeThread({ paneKey: 'cycle-a', timestamp: 120 })
    const cycleB = makeThread({ paneKey: 'cycle-b', timestamp: 130 })

    const plan = planClearCompletedActivity(
      [parent],
      { activityClearedAtByPaneKey: {} },
      500,
      undefined,
      {
        hiddenCandidates: [child, cycleA, cycleB],
        parentPaneKeyByChild: new Map([
          ['child', 'parent'],
          ['cycle-a', 'cycle-b'],
          ['cycle-b', 'cycle-a']
        ])
      }
    )

    expect(plan).toEqual({
      cutoffPatch: { parent: 500, child: 500 },
      restorePatch: { parent: null, child: null },
      clearedThreadCount: 1
    })
  })
})
