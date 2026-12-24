// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { runtimeOwnedRepoState } from '../../../repos/repo.test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { WorktreeCreate } from '../../../../../../shared/rpc-contract/workspaces/worktree-create-params'
import {
  WorktreeCreateIdempotencyLedger,
  worktreeCreateDedupeOptions
} from '../../../../../../main/runtime/workspaces/creation/worktree-create-idempotency'
import type { AppState } from '../../../types'
import { stubRuntimeEnvironmentBridge } from '@/runtime/rpc/testing/runtime-environment-bridge-fixture'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

type CreateArgs = Parameters<AppState['createWorktree']>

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
    vi.useRealTimers()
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

    const result = await store.getState().createWorktree(REPO_ID, 'feat', undefined, 'skip')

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

    const result = await store.getState().createWorktree(REPO_ID, 'feat', undefined, 'skip')

    expect(result.worktree.hostId).toBe('ssh:box-1')
    expect(result.worktree.runtimeOwnerEnvironmentId).toBe('env-remote-1')
  })

  it('answers a Retry with the workspace whose reply was lost, unless it asks for something else', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000 })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ledger = new WorktreeCreateIdempotencyLedger()
    const paths: string[] = []
    let linkDrops = true
    stubRuntimeEnvironmentBridge({
      call: async (request: RuntimeEnvironmentCallRequest) => {
        if (request.method !== 'worktree.create') {
          return createCompatibleRuntimeStatusResponseIfNeeded(request)
        }
        const options = worktreeCreateDedupeOptions(WorktreeCreate.parse(request.params), 'desktop')
        const create = async () => {
          const path = `/workspace/feat-${paths.length + 1}`
          paths.push(path)
          return { worktree: makeWorktree({ id: `${REPO_ID}::${path}`, repoId: REPO_ID, path }) }
        }
        let result: Awaited<ReturnType<typeof create>>
        try {
          result = await ledger.run(options, create, ({ worktree }) => worktree.id)
        } catch (error) {
          const message = String(error)
          return { id: '1', ok: false, error: { code: 'request_mismatch', message } }
        }
        if (linkDrops) {
          throw new Error('link dropped')
        }
        return { id: '1', ok: true, result }
      }
    })
    const store = createTestStore()
    const repos = runtimeOwnedRepoState(ENV_ID, REPO_ID, '/workspace/repo')
    seedStore(store, { ...repos, sortBy: 'manual' })
    const args: CreateArgs = [REPO_ID, 'feat', undefined, 'skip']
    args[18] = 'creation-1'

    await expect(store.getState().createWorktree(...args)).rejects.toThrow('link dropped')
    linkDrops = false
    vi.setSystemTime(9_000)
    const retried = await store.getState().createWorktree(...args)
    expect(retried.worktree.path).toBe('/workspace/feat-1')
    expect(paths).toEqual(['/workspace/feat-1'])

    args[10] = 'codex'
    const changed = await store.getState().createWorktree(...args)
    expect(changed.worktree.path).toBe('/workspace/feat-2')

    ledger.forgetWorktree(retried.worktree.id)
    args[10] = undefined
    const afterRemoval = await store.getState().createWorktree(...args)
    expect(afterRemoval.worktree.path).toBe('/workspace/feat-3')
  })
})
