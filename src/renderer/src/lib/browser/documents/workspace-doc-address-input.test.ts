import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { resolveTypedWorkspaceDocAddress } from './workspace-doc-address-input'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('opens a Windows-style .\\ path as a workspace document', () => {
  const worktreeId = 'repo-1::/srv/repo'
  useAppStore.setState({
    repos: [
      {
        id: 'repo-1',
        path: '/srv/repo',
        displayName: 'repo',
        badgeColor: '#000000',
        addedAt: 0,
        executionHostId: 'runtime:env-1'
      }
    ],
    worktreesByRepo: {
      'repo-1': [
        makeWorktree({
          id: worktreeId,
          repoId: 'repo-1',
          path: '/srv/repo',
          hostId: 'runtime:env-1'
        })
      ]
    }
  })

  expect(
    resolveTypedWorkspaceDocAddress(useAppStore.getState(), worktreeId, '.\\docs\\page.html')
  ).toEqual({
    status: 'workspace-doc',
    docLocation: { kind: 'workspace-doc', worktreeId, filePath: '/srv/repo/docs/page.html' }
  })
})
