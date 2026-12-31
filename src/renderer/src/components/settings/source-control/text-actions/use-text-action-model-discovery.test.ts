// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { useTextActionModelDiscovery } from './use-text-action-model-discovery'

const listed = vi.hoisted((): unknown[] => [])
vi.mock('@/runtime/source-control/git/runtime-git-model-discovery', () => ({
  discoverRuntimeCommitMessageModels: async (context: unknown) => {
    listed.push(context)
    return { success: false, models: [], defaultModelId: '' }
  }
}))

afterEach(cleanup)

it('lists a server project’s models on the server when this computer shares its repo id', async () => {
  const repo = { id: 'repo-1', displayName: 'storefront', badgeColor: '#000', addedAt: 1 }
  const worktree = (hostId: 'local' | 'runtime:env-1', path: string) => ({
    id: `repo-1::${path}`,
    repoId: 'repo-1',
    hostId,
    path,
    head: 'abc',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'main',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  })
  useAppStore.setState({
    repos: [
      { ...repo, path: '/home/dana/storefront', executionHostId: 'local' },
      { ...repo, path: '/srv/storefront', executionHostId: 'runtime:env-1' }
    ],
    worktreesByRepo: {
      'repo-1': [
        worktree('local', '/home/dana/storefront'),
        worktree('runtime:env-1', '/srv/storefront')
      ]
    }
  })
  const { result } = renderHook(() =>
    useTextActionModelDiscovery(
      'runtime:env-1',
      'repo-1',
      async () => {},
      undefined,
      undefined,
      'this-device',
      'runtime:env-1'
    )
  )

  await act(async () => result.current.discover('opencode'))

  expect(listed).toEqual([
    expect.objectContaining({
      target: { kind: 'environment', environmentId: 'env-1' },
      worktreeId: 'repo-1::/srv/storefront'
    })
  ])
})
