import { describe, expect, it } from 'vitest'
import type { SidebarThread } from '../thread-record'
import { filterListedThreads, splitPinnedThreads } from './thread-list-filter'

function thread(overrides: Partial<SidebarThread> & { paneKey: string }): SidebarThread {
  return {
    paneTitle: 'Fix login flow',
    agentType: 'claude',
    unread: false,
    tab: { id: overrides.paneKey, title: 'Fix login flow', defaultTitle: 'Terminal 1' },
    repo: { id: 'repo-1', displayName: 'orca' },
    worktree: {
      id: 'wt-1',
      repoId: 'repo-1',
      displayName: 'auth-fix',
      branch: 'refs/heads/feat/auth',
      linkedPR: 1234
    },
    ...overrides
  } as SidebarThread
}

describe('thread-list-filter', () => {
  const rows = [
    thread({ paneKey: 'a', paneTitle: 'Fix auth redirect', unread: true }),
    thread({
      paneKey: 'b',
      paneTitle: 'Polish sidebar',
      unread: false,
      repo: { id: 'repo-2', displayName: 'doop' } as SidebarThread['repo'],
      worktree: {
        id: 'wt-2',
        repoId: 'repo-2',
        displayName: 'main',
        branch: 'refs/heads/main',
        linkedPR: 567
      } as SidebarThread['worktree']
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
      worktree: {
        id: 'wt-gl',
        repoId: 'repo-1',
        displayName: 'mr-branch',
        branch: 'refs/heads/fix/gl',
        linkedPR: null,
        linkedGitLabMR: 418
      } as SidebarThread['worktree']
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
