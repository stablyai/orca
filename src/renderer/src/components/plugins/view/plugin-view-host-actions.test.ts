import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useAppStore } from '@/store'

const activate = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/workspace/activation/sidebar-worktree-activation', () => ({
  activateWorktreeFromSidebar: activate
}))

import { openRuntimeWorktree } from './plugin-view-host-actions'

function row(overrides: Partial<Worktree> & { repoId: string }): Worktree {
  return {
    id: 'repo::/srv/w',
    path: '/srv/w',
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: 'Workspace',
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

function open(hostId: `runtime:${string}`): ReturnType<typeof openRuntimeWorktree> {
  return openRuntimeWorktree({
    kind: 'open-runtime-worktree',
    requestId: 'r1',
    worktreeId: 'repo::/srv/w',
    executionHostId: hostId
  })
}

describe('openRuntimeWorktree', () => {
  beforeEach(() => {
    activate.mockClear()
  })

  it("opens a paired server's own SSH worktree by its listed id", () => {
    useAppStore.setState({
      worktreesByRepo: {
        repo: [row({ repoId: 'repo', hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'env1' })]
      }
    })
    expect(open('runtime:env1')).toEqual({ requestId: 'r1', ok: true })
    expect(activate).toHaveBeenCalledWith('repo::/srv/w', 'ssh:box')
  })

  it('refuses a same-id row owned by another server', () => {
    useAppStore.setState({
      worktreesByRepo: {
        repo: [row({ repoId: 'repo', hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'env2' })]
      }
    })
    expect(open('runtime:env1')).toMatchObject({ ok: false, code: 'workspace_not_found' })
    expect(activate).not.toHaveBeenCalled()
  })

  it('still opens a row whose hostId is the runtime host', () => {
    useAppStore.setState({
      worktreesByRepo: { repo: [row({ repoId: 'repo', hostId: 'runtime:env1' })] }
    })
    expect(open('runtime:env1')).toEqual({ requestId: 'r1', ok: true })
    expect(activate).toHaveBeenCalledWith('repo::/srv/w', 'runtime:env1')
  })
})
