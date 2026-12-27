import { expect, it } from 'vitest'
import type { Worktree } from '#shared/worktree/types'
import { classifyChildAgents } from '../threads/activity-thread-child-agent'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { partitionVisibleActivityThreads } from '../threads/use-agent-pane-threads'
import { planClearCompletedActivity } from './activity-clear-completed'

const WORKTREE: Worktree = {
  id: 'repo::/tmp/repo',
  repoId: 'repo',
  path: '/tmp/repo',
  head: 'abc123',
  branch: 'main',
  isBare: false,
  isMainWorktree: true,
  displayName: 'repo',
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

function agentThread(
  paneKey: string,
  parentPaneKey: string | null,
  overrides: Partial<AgentPaneThread> = {}
): AgentPaneThread {
  const entry: AgentPaneThread['paneEntry'] = {
    paneKey,
    state: 'done',
    prompt: paneKey,
    updatedAt: 100,
    stateStartedAt: 100,
    stateHistory: [],
    ...(parentPaneKey
      ? { orchestration: { taskId: paneKey, dispatchId: paneKey, parentPaneKey } }
      : {})
  }
  const tab: AgentPaneThread['tab'] = {
    id: `tab-${paneKey}`,
    ptyId: null,
    worktreeId: WORKTREE.id,
    title: paneKey,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const event: AgentPaneThread['events'][number] = {
    id: paneKey,
    state: 'done',
    timestamp: 100,
    observedAt: 100,
    worktree: WORKTREE,
    repo: null,
    entry,
    tab,
    agentType: 'claude',
    agentAlive: false,
    unread: true
  }
  return {
    paneKey,
    paneTitle: paneKey,
    worktree: WORKTREE,
    repo: null,
    tab,
    agentType: 'claude',
    currentAgentState: null,
    currentAgentEntry: null,
    paneEntry: entry,
    responsePreview: '',
    latestTimestamp: 100,
    latestEvent: event,
    events: [event],
    unread: true,
    ...overrides
  }
}

// Clearing drops rows the user cannot see, so it must not reach past live or filtered-out children.
it('clears the finished chain folded under a parent, not live or filtered-out branches', () => {
  const threads = [
    agentThread('grandchild', 'child', { latestTimestamp: 650 }),
    agentThread('child', 'parent'),
    agentThread('parent', null),
    agentThread('live-child', 'parent', { currentAgentState: 'working' }),
    agentThread('under-live', 'live-child'),
    agentThread('read-child', 'parent', { unread: false })
  ]
  const { hidden, parentPaneKeyByChild } = classifyChildAgents(threads)
  const { visibleThreads, hiddenChildCandidates } = partitionVisibleActivityThreads({
    scopeVisibleThreads: threads,
    readFilter: 'unread',
    query: '',
    effectiveSelectedPaneKey: null,
    showChildAgents: false,
    hiddenChildAgentPaneKeys: hidden
  })
  expect(visibleThreads.map((thread) => thread.paneKey)).toEqual(['parent', 'live-child'])

  expect(
    planClearCompletedActivity(
      visibleThreads,
      { activityClearedAtByPaneKey: { parent: 50 } },
      500,
      undefined,
      { hiddenCandidates: hiddenChildCandidates, parentPaneKeyByChild }
    )
  ).toEqual({
    cutoffPatch: { parent: 500, child: 500, grandchild: 650 },
    restorePatch: { parent: 50, child: null, grandchild: null },
    clearedThreadCount: 1
  })
})
