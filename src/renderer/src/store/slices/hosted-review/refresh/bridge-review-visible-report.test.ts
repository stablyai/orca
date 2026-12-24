// @vitest-environment happy-dom
// #53572: main's PR coordinator polls the reported rows, so GitHub bridge rows leave the report
// while main says the window is inactive, and come back when it is active again.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { visibleReviewWorktreeIdsForState } from './use-visible-review-refresh-reporting'
import { setPRAutoRefreshCadence } from '../../../../../../shared/source-control/hosted-review/review-refresh-policy'

let reportActive: (active: boolean) => void = () => {}

beforeAll(() => {
  vi.stubGlobal('api', {
    ui: {
      onWindowActiveChanged: (callback: (active: boolean) => void) => {
        reportActive = callback
        return () => {}
      },
      isWindowActive: () => new Promise<boolean>(() => {})
    }
  })
})

function githubRepo(id: string, path: string): Repo {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#000',
    addedAt: 0,
    executionHostId: 'local',
    gitRemoteIdentity: {
      canonicalKey: `github.com/o/${id}`,
      remoteName: 'origin',
      remoteUrl: `https://github.com/o/${id}.git`
    }
  }
}

function visibleIds(): string[] {
  const repos = [
    githubRepo('bridge', '\\\\wsl.localhost\\Ubuntu\\home\\me\\bridge'),
    githubRepo('native', 'C:\\src\\native')
  ]
  const worktrees = repos.map((repo) =>
    makeWorktree({ id: `${repo.id}::wt`, repoId: repo.id, path: `${repo.path}\\wt`, linkedPR: 42 })
  )
  const store = createTestStore()
  seedStore(store, {
    repos,
    worktreesByRepo: Object.fromEntries(worktrees.map((w) => [w.repoId, [w]]))
  })
  store.getState().setVisibleReviewCardWorktreeIds(worktrees.map((w) => w.id))
  return visibleReviewWorktreeIdsForState(store.getState())
}

describe('visible PR report for GitHub bridge rows', () => {
  it('drops bridge rows while the window is inactive and restores them when active', () => {
    expect(visibleIds()).toEqual(['bridge::wt', 'native::wt'])
    reportActive(false)
    expect(visibleIds()).toEqual(['native::wt'])
    reportActive(true)
    expect(visibleIds()).toEqual(['bridge::wt', 'native::wt'])
  })
  it('keeps an untimed bridge row (PR Updates Off) in the report, so reactivation never re-exposes it', () => {
    setPRAutoRefreshCadence('off')
    try {
      reportActive(false)
      expect(visibleIds()).toEqual(['bridge::wt', 'native::wt'])
      reportActive(true)
      expect(visibleIds()).toEqual(['bridge::wt', 'native::wt'])
    } finally {
      setPRAutoRefreshCadence('default')
    }
  })
})
