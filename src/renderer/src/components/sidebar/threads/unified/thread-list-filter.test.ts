import { describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '#shared/worktree/types'
import type { SidebarThread } from '../thread-record'
import { filterListedThreads, splitPinnedThreads } from './thread-list-filter'

function makeRepo(overrides: Partial<Repo> & { id: string; displayName: string }): Repo {
  return {
    path: `/repos/${overrides.displayName}`,
    badgeColor: '#666666',
    addedAt: 0,
    ...overrides
  }
}

function makeWorktree(
  overrides: Partial<Worktree> & { id: string; repoId: string; displayName: string }
): Worktree {
  return {
    path: `/repos/${overrides.displayName}`,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function makeTab(id: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId: 'wt-1',
    title: 'Fix login flow',
    defaultTitle: 'Terminal 1',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function thread(overrides: Partial<SidebarThread> & { paneKey: string }): SidebarThread {
  return {
    paneTitle: 'Fix login flow',
    agentType: 'claude',
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 0,
    latestEvent: null,
    events: [],
    unread: false,
    tab: makeTab(overrides.paneKey),
    repo: makeRepo({ id: 'repo-1', displayName: 'orca' }),
    worktree: makeWorktree({
      id: 'wt-1',
      repoId: 'repo-1',
      displayName: 'auth-fix',
      branch: 'refs/heads/feat/auth',
      linkedPR: 1234
    }),
    ...overrides
  }
}

describe('thread-list-filter', () => {
  const rows = [
    thread({ paneKey: 'a', paneTitle: 'Fix auth redirect', unread: true }),
    thread({
      paneKey: 'b',
      paneTitle: 'Polish sidebar',
      unread: false,
      repo: makeRepo({ id: 'repo-2', displayName: 'doop' }),
      worktree: makeWorktree({
        id: 'wt-2',
        repoId: 'repo-2',
        displayName: 'main',
        branch: 'refs/heads/main',
        linkedPR: 567
      })
    })
  ]

  it('matches query tokens across title, project, workspace, branch, and PR number', () => {
    expect(filterListedThreads(rows, 'auth #1234', false).map((r) => r.paneKey)).toEqual(['a'])
    expect(filterListedThreads(rows, 'doop 567', false).map((r) => r.paneKey)).toEqual(['b'])
    expect(filterListedThreads(rows, 'feat/auth', false).map((r) => r.paneKey)).toEqual(['a'])
    expect(filterListedThreads(rows, '', true).map((r) => r.paneKey)).toEqual(['a'])
    expect(filterListedThreads(rows, 'missing', false)).toEqual([])
  })

  it('extracts pinned threads without duplicating them in rest', () => {
    const { pinned, rest } = splitPinnedThreads(rows, new Set(['b']))
    expect(pinned.map((r) => r.paneKey)).toEqual(['b'])
    expect(rest.map((r) => r.paneKey)).toEqual(['a'])
  })

  it('matches derived titles, GitLab MRs, and resolved review numbers', () => {
    const gitlabRow = thread({
      paneKey: 'gl',
      paneTitle: 'Terminal 1',
      worktree: makeWorktree({
        id: 'wt-gl',
        repoId: 'repo-1',
        displayName: 'mr-branch',
        branch: 'refs/heads/fix/gl',
        linkedPR: null,
        linkedGitLabMR: 418
      })
    })
    expect(filterListedThreads([gitlabRow], '!418', false).map((r) => r.paneKey)).toEqual(['gl'])
    expect(
      filterListedThreads([gitlabRow], 'authentication', false, {
        titleOf: () => 'Fix authentication',
        reviewOf: () => ({ number: 999, provider: 'github' })
      }).map((r) => r.paneKey)
    ).toEqual(['gl'])
    expect(
      filterListedThreads([gitlabRow], '#999', false, {
        reviewOf: () => ({ number: 999, provider: 'github' })
      }).map((r) => r.paneKey)
    ).toEqual(['gl'])
  })
})
