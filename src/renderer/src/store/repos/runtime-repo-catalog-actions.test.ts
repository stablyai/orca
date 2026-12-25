// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type * as RuntimeRpc from '../../runtime/rpc/calls/runtime-rpc-call'
import { createTestStore } from '../testing/app-store-test-fixture'

const scanned: string[] = []

vi.mock('../../runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpc>()),
  callRuntimeRpc: vi.fn(async (_target: unknown, method: string, params?: { repo?: string }) => {
    if (method === 'repo.list') {
      return {
        repos: [
          {
            id: 'repo-1',
            path: '/srv/repo-1',
            displayName: 'repo-1',
            badgeColor: '#000',
            addedAt: 1
          }
        ]
      }
    }
    if (method === 'worktree.detectedList') {
      const repoId = String(params?.repo ?? '')
      scanned.push(repoId)
      return {
        repoId,
        authoritative: true,
        source: 'git',
        worktrees: [
          {
            id: `${repoId}::/srv/repo-1`,
            repoId,
            path: '/srv/repo-1',
            head: 'abc',
            branch: 'main',
            isBare: false,
            isMainWorktree: true,
            displayName: 'main',
            comment: '',
            linkedIssue: null,
            linkedPR: null,
            linkedLinearIssue: null,
            linkedGitLabMR: null,
            linkedGitLabIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0,
            ownership: 'orca-managed',
            selectedCheckout: true,
            visible: true
          }
        ]
      }
    }
    throw Object.assign(new Error(`unsupported ${method}`), { code: 'method_not_found' })
  })
}))

it('scans a newly appearing paired project once on a list-only catalog read', async () => {
  const store = createTestStore()
  store.setState({ fetchWorktreeLineage: async () => undefined })

  await store.getState().fetchRuntimeEnvironmentRepos('env-a')
  await vi.waitFor(() => {
    expect(store.getState().worktreesByRepo['repo-1']?.map((w) => w.id)).toEqual([
      'repo-1::/srv/repo-1'
    ])
  })
  expect(scanned).toEqual(['repo-1'])

  await store.getState().fetchRuntimeEnvironmentRepos('env-a')
  await Promise.resolve()
  expect(scanned).toEqual(['repo-1'])
})
