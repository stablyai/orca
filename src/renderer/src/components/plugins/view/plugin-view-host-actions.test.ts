import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const activate = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/workspace/activation/sidebar-worktree-activation', () => ({
  activateWorktreeFromSidebar: activate
}))

import { openRuntimeWorktree } from './plugin-view-host-actions'

const RUNTIME_WORKTREE = 'repo::/srv/w'

function openRuntime(hostId: `runtime:${string}`): ReturnType<typeof openRuntimeWorktree> {
  return openRuntimeWorktree({
    kind: 'open-runtime-worktree',
    requestId: 'r1',
    worktreeId: RUNTIME_WORKTREE,
    executionHostId: hostId
  })
}

function seedRuntimeRow(overrides: Partial<Worktree>): void {
  useAppStore.setState({
    worktreesByRepo: {
      repo: [makeWorktree({ id: RUNTIME_WORKTREE, repoId: 'repo', path: '/srv/w', ...overrides })]
    }
  })
}

describe('openRuntimeWorktree', () => {
  afterEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    activate.mockClear()
  })

  it("opens a paired server's own SSH worktree by its listed id", () => {
    seedRuntimeRow({ hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'env1' })
    expect(openRuntime('runtime:env1')).toEqual({ requestId: 'r1', ok: true })
    expect(activate).toHaveBeenCalledWith(RUNTIME_WORKTREE, 'ssh:box')
  })

  it('refuses a same-id row owned by another server', () => {
    seedRuntimeRow({ hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'env2' })
    expect(openRuntime('runtime:env1')).toMatchObject({ ok: false, code: 'workspace_not_found' })
    expect(activate).not.toHaveBeenCalled()
  })

  it('still opens a row whose hostId is the runtime host', () => {
    seedRuntimeRow({ hostId: 'runtime:env1' })
    expect(openRuntime('runtime:env1')).toEqual({ requestId: 'r1', ok: true })
    expect(activate).toHaveBeenCalledWith(RUNTIME_WORKTREE, 'runtime:env1')
  })
})
