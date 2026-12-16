// @vitest-environment happy-dom
// #53572: after an app switch, main's report of the window turning active must put GitHub bridge
// rows back in the visible report, or main's coordinator never polls them until something else changes.
import { renderHook } from '@testing-library/react'
import { act } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import { seedStore } from '../../../testing/app-store-test-fixture'
import { useAppStore } from '../../../index'
import { useVisibleReviewRefreshReporting } from './use-visible-review-refresh-reporting'

vi.mock('../../../index', async () => {
  const { createTestStore } = await import('../../../testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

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

const repo: Repo = {
  id: 'bridge',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\bridge',
  displayName: 'bridge',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local',
  gitRemoteIdentity: {
    canonicalKey: 'github.com/o/bridge',
    remoteName: 'origin',
    remoteUrl: 'https://github.com/o/bridge.git'
  }
}

describe('visible PR report after the window turns active again', () => {
  it('reports the GitHub bridge row again on main’s active report alone', async () => {
    const worktree = makeWorktree({
      id: 'bridge::wt',
      repoId: 'bridge',
      path: `${repo.path}\\wt`,
      linkedPR: 42
    })
    const reports: string[][] = []
    seedStore(useAppStore, {
      repos: [repo],
      worktreesByRepo: { bridge: [worktree] },
      reportVisibleGitHubPRRefreshCandidates: async (ids: string[]) => {
        reports.push(ids)
      }
    })
    useAppStore.getState().setVisibleReviewCardWorktreeIds([worktree.id])
    renderHook(() => useVisibleReviewRefreshReporting())
    await act(async () => {})
    expect(reports.at(-1)).toEqual(['bridge::wt'])

    await act(async () => reportActive(false))
    expect(reports.at(-1)).toEqual([])
    await act(async () => reportActive(true))
    expect(reports.at(-1)).toEqual(['bridge::wt'])
  })
})
