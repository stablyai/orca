// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { toastError, runPullRequestStateUpdate } = vi.hoisted(() => ({
  toastError: vi.fn(),
  runPullRequestStateUpdate: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))
vi.mock('@/components/github/github-work-item-edit-mutations', () => ({
  runPullRequestStateUpdate
}))

import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { changePullRequestState } from './merge-actions'
import { markPullRequestReadyForReview } from './ready-for-review'

const item = {
  id: 'pr-1',
  type: 'pr',
  number: 1,
  title: 'Fix',
  state: 'open',
  url: 'https://github.com/o/r/pull/1',
  labels: [],
  updatedAt: '2026-12-13T00:00:00Z',
  author: null,
  repoId: 'repo-1'
} satisfies GitHubWorkItem

describe('pull request state IPC failure toasts', () => {
  beforeEach(() => toastError.mockClear())
  afterEach(() => vi.unstubAllGlobals())

  it('shows the close reason without Electron’s invoke wrapper', async () => {
    runPullRequestStateUpdate.mockRejectedValue(
      new Error(
        "Error invoking remote method 'gh:updatePRState': Error: Permission denied for this repository"
      )
    )

    await changePullRequestState({
      canMutateState: true,
      statePending: false,
      nextState: 'closed',
      localState: 'open',
      item,
      repoPath: '/repo',
      repoId: 'repo-1',
      projectOrigin: undefined,
      prRepo: null,
      confirm: async () => true,
      setStatePending: vi.fn(),
      applyStatePatch: vi.fn(),
      onMutated: vi.fn()
    })

    expect(toastError).toHaveBeenCalledOnce()
    expect(toastError).toHaveBeenCalledWith('Permission denied for this repository')
  })

  it('shows the mark-ready reason without Electron’s invoke wrapper', async () => {
    vi.stubGlobal('api', {
      gh: {
        markPRReadyForReview: vi
          .fn()
          .mockRejectedValue(
            new Error(
              "Error invoking remote method 'gh:markPRReadyForReview': Error: Pull request is not a draft"
            )
          )
      }
    })

    await markPullRequestReadyForReview({
      item,
      repoPath: '/repo',
      repoId: 'repo-1',
      prRepo: null,
      mergeTarget: { kind: 'local' },
      setReadyPending: vi.fn(),
      applyStatePatch: vi.fn(),
      onMutated: vi.fn()
    })

    expect(toastError).toHaveBeenCalledOnce()
    expect(toastError).toHaveBeenCalledWith('Pull request is not a draft')
  })
})
