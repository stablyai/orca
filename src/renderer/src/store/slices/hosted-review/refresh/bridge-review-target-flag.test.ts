// #53572: refresh target builders mark legacy wsl.exe bridge repos so their polls pause on blur.
import { describe, expect, it } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { AppState } from '../../../types'
import { getVisibleHostedReviewRefreshTargets } from './visible-hosted-review-refresh-targets'
import { createWorkspaceReferenceRefreshTargetsSelector } from '@/components/sidebar/workspace-card/review/workspace-reference-refresh-targets'

const REPOS = [
  ['bridge', '\\\\wsl.localhost\\Ubuntu\\home\\me\\bridge', 'local'],
  ['native', 'C:\\src\\native', 'local'],
  ['wslhost', '\\\\wsl.localhost\\Ubuntu\\home\\me\\wslhost', 'runtime:wsl-ubuntu']
] as const

function seeded(): AppState {
  const repos = REPOS.map(([id, path, executionHostId]): Repo => ({
    id,
    path,
    displayName: id,
    badgeColor: '#000',
    addedAt: 0,
    executionHostId,
    gitRemoteIdentity: {
      canonicalKey: `gitlab.com/o/${id}`,
      remoteName: 'origin',
      remoteUrl: `https://gitlab.com/o/${id}.git`
    }
  }))
  const worktrees = repos.map((repo) =>
    makeWorktree({
      id: `${repo.id}::wt`,
      repoId: repo.id,
      path: `${repo.path}\\wt`,
      linkedItems: [
        { provider: 'gitlab', type: 'mr', number: 7 },
        { provider: 'gitlab', type: 'mr', number: 8 }
      ]
    })
  )
  const store = createTestStore()
  seedStore(store, {
    repos,
    worktreesByRepo: Object.fromEntries(worktrees.map((w) => [w.repoId, [w]])),
    // An open browser tab keeps each workspace awake, so its references are polled.
    browserTabsByWorktree: Object.fromEntries(
      worktrees.map((w) => [
        w.id,
        [
          {
            id: `${w.id}-browser`,
            worktreeId: w.id,
            label: 'Browser',
            activePageId: 'page',
            url: 'about:blank',
            title: '',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1
          }
        ]
      ])
    )
  })
  store.getState().reviewVisibility.setState({ reported: worktrees.map((w) => w.id) })
  return store.getState()
}

function flagsByRepo(targets: { key: string; bridge?: boolean }[]): Record<string, boolean> {
  const flags: Record<string, boolean> = {}
  for (const [id] of REPOS) {
    const target = targets.find((t) => t.key.includes(id))
    if (target) {
      flags[id] = target.bridge === true
    }
  }
  return flags
}

describe('refresh target builders: bridge flag', () => {
  it('marks only a local repo at a WSL UNC path in branch review targets', () => {
    const state = seeded()
    expect(flagsByRepo(getVisibleHostedReviewRefreshTargets(state, () => state))).toEqual({
      bridge: true,
      native: false,
      wslhost: false
    })
  })

  it('marks only a local repo at a WSL UNC path in linked reference targets', () => {
    const state = seeded()
    const targets = createWorkspaceReferenceRefreshTargetsSelector()(state, true)
    expect(flagsByRepo(targets)).toEqual({ bridge: true, native: false, wslhost: false })
  })
})
