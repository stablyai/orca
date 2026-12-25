// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { runtimeOwnedRepoState } from '../../../repos/repo.test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { stubRuntimeEnvironmentBridge } from '@/runtime/rpc/testing/runtime-environment-bridge-fixture'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

const ENV_ID = 'env-remote-1'
const REPO_ID = 'repo-remote-1'
const CHILD_ID = `${REPO_ID}::/workspace/repo-feat`

function stubRemoteCreate(worktree: Worktree): void {
  stubRuntimeEnvironmentBridge({
    call: vi.fn(
      async (request: RuntimeEnvironmentCallRequest) =>
        createCompatibleRuntimeStatusResponseIfNeeded(request) ?? {
          id: '1',
          ok: true,
          result: request.method === 'worktree.create' ? { worktree } : {}
        }
    )
  })
}

describe('createWorktree host ownership adoption', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('returns runtime:<envId> when remote orcad reports hostId local', async () => {
    stubRemoteCreate(
      makeWorktree({
        id: CHILD_ID,
        repoId: REPO_ID,
        hostId: 'local',
        path: '/workspace/repo-feat'
      })
    )
    const store = createTestStore()
    seedStore(store, runtimeOwnedRepoState(ENV_ID, REPO_ID, '/workspace/repo'))

    const result = await store
      .getState()
      .createWorktree({ repoId: REPO_ID, name: 'feat', setupDecision: 'skip' })

    expect(result.worktree.hostId).toBe('runtime:env-remote-1')
  })

  it('preserves ssh hostId on paired-hub worktrees while stamping runtimeOwnerEnvironmentId', async () => {
    stubRemoteCreate(
      makeWorktree({
        id: CHILD_ID,
        repoId: REPO_ID,
        hostId: 'ssh:box-1',
        path: '/workspace/repo-feat'
      })
    )
    const store = createTestStore()
    seedStore(store, runtimeOwnedRepoState(ENV_ID, REPO_ID, '/workspace/repo'))

    const result = await store
      .getState()
      .createWorktree({ repoId: REPO_ID, name: 'feat', setupDecision: 'skip' })

    expect(result.worktree.hostId).toBe('ssh:box-1')
    expect(result.worktree.runtimeOwnerEnvironmentId).toBe('env-remote-1')
  })
})
