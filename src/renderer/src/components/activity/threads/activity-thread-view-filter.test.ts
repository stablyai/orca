import { expect, it } from 'vitest'
import { agentListStatusNeedsYou } from '../../../../../shared/agent-status/presentation/agent-list-status'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { activityThreadNeedsAttention } from './activity-thread-presentation'
import {
  filterThreadsForView,
  selectBadgeCountThreads,
  type ActivityThreadViewFilter
} from './activity-thread-view-filter'
import type { ActivityEvent, AgentPaneThread } from './activity-thread-types'

const testWorktree: Worktree = {
  id: 'worktree-1',
  repoId: 'repo-1',
  path: '/projects/orca/worktree-1',
  head: 'abc123',
  branch: 'feat/test',
  isBare: false,
  isMainWorktree: false,
  displayName: 'Test worktree',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

function makeTab(id: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId: testWorktree.id,
    title: 'Codex',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function makeHistoricalEvent(
  paneKey: string,
  state: ActivityEvent['state'],
  unread: boolean
): ActivityEvent {
  const entry: AgentStatusEntry = {
    state,
    prompt: '',
    updatedAt: 1,
    stateStartedAt: 1,
    paneKey,
    stateHistory: []
  }
  return {
    id: `event-${paneKey}`,
    state,
    timestamp: 1,
    observedAt: 1,
    worktree: testWorktree,
    repo: null,
    entry,
    tab: makeTab(`tab-${paneKey}`),
    agentType: 'codex',
    agentAlive: false,
    unread
  }
}

function makeThread(overrides: Partial<AgentPaneThread> & { paneKey: string }): AgentPaneThread {
  return {
    paneTitle: overrides.paneKey,
    worktree: testWorktree,
    repo: null,
    tab: makeTab(`tab-${overrides.paneKey}`),
    agentType: 'codex',
    unread: false,
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 1,
    latestEvent: null,
    events: [],
    ...overrides
  }
}

const baseFilter: ActivityThreadViewFilter = {
  readFilter: 'all',
  needsYouOnly: false,
  matchesSearchQuery: () => true,
  effectiveSelectedPaneKey: null,
  showChildAgents: false,
  hiddenChildAgentPaneKeys: new Set<string>()
}

it('treats blocked, waiting and permission statuses as needing attention', () => {
  expect(
    activityThreadNeedsAttention(makeThread({ paneKey: 'b', currentAgentState: 'blocked' }))
  ).toBe(true)
  expect(
    activityThreadNeedsAttention(makeThread({ paneKey: 'w', currentAgentState: 'waiting' }))
  ).toBe(true)
  expect(agentListStatusNeedsYou('permission')).toBe(true)
})

it('does not flag working or finished threads as needing attention', () => {
  expect(
    activityThreadNeedsAttention(makeThread({ paneKey: 'w', currentAgentState: 'working' }))
  ).toBe(false)
  expect(activityThreadNeedsAttention(makeThread({ paneKey: 'd' }))).toBe(false)
})

it('keeps only attention threads plus the selected row when needsYouOnly is on', () => {
  const threads = [
    makeThread({ paneKey: 'blocked', currentAgentState: 'blocked' }),
    makeThread({ paneKey: 'working', currentAgentState: 'working' }),
    makeThread({ paneKey: 'selected', currentAgentState: 'working' }),
    makeThread({ paneKey: 'done' }),
    makeThread({ paneKey: 'waiting', currentAgentState: 'waiting' })
  ]

  const visible = filterThreadsForView(threads, {
    ...baseFilter,
    needsYouOnly: true,
    effectiveSelectedPaneKey: 'selected'
  })

  expect(visible.map((thread) => thread.paneKey)).toEqual(['blocked', 'selected', 'waiting'])
})

it('composes needsYouOnly with the unread read filter', () => {
  const threads = [
    makeThread({
      paneKey: 'unread-historical-blocked',
      latestEvent: makeHistoricalEvent('unread-historical-blocked', 'blocked', true),
      unread: true
    }),
    makeThread({
      paneKey: 'read-historical-blocked',
      latestEvent: makeHistoricalEvent('read-historical-blocked', 'blocked', false),
      unread: false
    }),
    makeThread({ paneKey: 'read-live-blocked', currentAgentState: 'blocked', unread: false }),
    makeThread({ paneKey: 'unread-working', currentAgentState: 'working', unread: true })
  ]

  const visible = filterThreadsForView(threads, {
    ...baseFilter,
    readFilter: 'unread',
    needsYouOnly: true
  })

  expect(visible.map((thread) => thread.paneKey)).toEqual([
    'unread-historical-blocked',
    'read-live-blocked'
  ])
})

it('composes needsYouOnly with hidden child agent panes', () => {
  const threads = [
    makeThread({ paneKey: 'root-blocked', currentAgentState: 'blocked' }),
    makeThread({ paneKey: 'child-blocked', currentAgentState: 'blocked' }),
    makeThread({ paneKey: 'child-selected', currentAgentState: 'working' })
  ]

  const visible = filterThreadsForView(threads, {
    ...baseFilter,
    needsYouOnly: true,
    effectiveSelectedPaneKey: 'child-selected',
    hiddenChildAgentPaneKeys: new Set(['child-blocked', 'child-selected'])
  })

  expect(visible.map((thread) => thread.paneKey)).toEqual(['root-blocked', 'child-selected'])
})

it('composes needsYouOnly with the search matcher', () => {
  const threads = [
    makeThread({ paneKey: 'match', paneTitle: 'fix tests', currentAgentState: 'blocked' }),
    makeThread({ paneKey: 'other', paneTitle: 'docs', currentAgentState: 'blocked' })
  ]

  const visible = filterThreadsForView(threads, {
    ...baseFilter,
    needsYouOnly: true,
    matchesSearchQuery: (thread) => thread.paneTitle.includes('fix')
  })

  expect(visible.map((thread) => thread.paneKey)).toEqual(['match'])
})

it('keeps running threads in badge counts when the needs-you-only filter is on', () => {
  const scopeVisibleThreads = [
    makeThread({ paneKey: 'blocked', currentAgentState: 'blocked' }),
    makeThread({ paneKey: 'working', currentAgentState: 'working' })
  ]
  const visibleThreads = filterThreadsForView(scopeVisibleThreads, {
    ...baseFilter,
    needsYouOnly: true
  })

  expect(
    selectBadgeCountThreads({
      scopeVisibleThreads,
      visibleThreads,
      badgeCountsIgnoreNeedsYou: true,
      needsYouOnly: true,
      filter: { ...baseFilter, needsYouOnly: true }
    }).map((thread) => thread.paneKey)
  ).toEqual(['blocked', 'working'])

  expect(
    selectBadgeCountThreads({
      scopeVisibleThreads,
      visibleThreads,
      badgeCountsIgnoreNeedsYou: false,
      needsYouOnly: true,
      filter: { ...baseFilter, needsYouOnly: true }
    }).map((thread) => thread.paneKey)
  ).toEqual(['blocked'])
})
