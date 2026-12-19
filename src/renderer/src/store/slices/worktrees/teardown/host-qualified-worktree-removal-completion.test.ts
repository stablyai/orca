import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CAPABILITIES } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import { WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  clearRuntimeCompatibilityCache,
  runtimeCompatibilityChecks
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'

const { callRuntimeRpcMock, getRuntimeEnvironmentStatusMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn(),
  getRuntimeEnvironmentStatusMock: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: callRuntimeRpcMock
}))

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  getRuntimeEnvironmentStatus: getRuntimeEnvironmentStatusMock
}))

const REPO_ID = 'repo-1'
const SHARED_PATH = '/shared/workspace'
const WORKTREE_ID = `${REPO_ID}::${SHARED_PATH}`
const ENV_ID = 'env-1'
const REMOTE_HOST_ID = `runtime:${ENV_ID}` as const
const COLLISION_ERROR = 'Error: this workspace exists on multiple hosts at the same path'

function setupStore(includeLocalTwin: boolean) {
  Object.defineProperty(globalThis, 'window', {
    value: {
      api: {
        worktrees: { remove: vi.fn(), forgetLocal: vi.fn() },
        hooks: {
          getTrust: vi.fn().mockResolvedValue({ trusted: true, hooks: null }),
          check: vi.fn().mockResolvedValue({ hasHooks: false, hooks: null, mayNeedUpdate: false })
        },
        ephemeralVm: { listRuntimes: vi.fn().mockResolvedValue([]) }
      }
    },
    configurable: true,
    writable: true
  })

  const store = createTestStore()
  const remoteRepo = {
    id: REPO_ID,
    path: '/remote/repo',
    displayName: 'repo-1',
    badgeColor: '#000',
    addedAt: 0,
    executionHostId: REMOTE_HOST_ID,
    runtimeEnvironmentId: ENV_ID
  }
  const remoteWorktree = makeWorktree({
    id: WORKTREE_ID,
    repoId: REPO_ID,
    path: SHARED_PATH,
    hostId: REMOTE_HOST_ID,
    runtimeOwnerEnvironmentId: ENV_ID
  })
  const repos = includeLocalTwin
    ? [
        {
          id: REPO_ID,
          path: '/local/repo',
          displayName: 'repo-1',
          badgeColor: '#000',
          addedAt: 0
        },
        remoteRepo
      ]
    : [remoteRepo]
  const worktrees = includeLocalTwin
    ? [
        makeWorktree({
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: SHARED_PATH,
          hostId: 'local'
        }),
        remoteWorktree
      ]
    : [remoteWorktree]

  seedStore(store, {
    repos,
    worktreesByRepo: { [REPO_ID]: worktrees },
    activeWorktreeId: includeLocalTwin ? WORKTREE_ID : null,
    activeWorkspaceExecutionHostId: includeLocalTwin ? 'local' : null,
    fetchWorktrees: vi.fn().mockResolvedValue(true)
  })
  return store
}

function worktreeRmCalls() {
  return callRuntimeRpcMock.mock.calls.filter(([, method]) => method === 'worktree.rm')
}

function compatibleStatus(runtimeId: string, capabilities: readonly string[]) {
  return {
    runtimeId,
    protocolVersion: '1',
    capabilities: [...capabilities]
  }
}

describe('colliding paired-remote worktree removal capability gate', () => {
  beforeEach(() => {
    clearRuntimeCompatibilityCache()
    runtimeCompatibilityChecks.clear()
    replaceRuntimeEnvironmentRevisions([{ id: ENV_ID, createdAt: 1, pairingRevision: 1 }])
    callRuntimeRpcMock.mockReset()
    callRuntimeRpcMock.mockResolvedValue({})
    getRuntimeEnvironmentStatusMock.mockReset()
  })

  afterEach(() => {
    replaceRuntimeEnvironmentRevisions([])
  })

  it('refuses a colliding paired-remote delete when the host does not advertise host-qualified worktree.rm', async () => {
    const store = setupStore(true)
    getRuntimeEnvironmentStatusMock.mockResolvedValueOnce(
      compatibleStatus('rt-old', ['worktree.remove-branch-policy.v1'])
    )

    const result = await store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: REMOTE_HOST_ID }, true)

    expect(result).toEqual({ ok: false, error: COLLISION_ERROR })
    expect(getRuntimeEnvironmentStatusMock).toHaveBeenCalledWith(ENV_ID, undefined)
    expect(worktreeRmCalls()).toHaveLength(0)
    expect(store.getState().worktreesByRepo[REPO_ID]).toHaveLength(2)
  })

  it('fails closed when the paired host status probe fails or the environment re-pairs mid-probe', async () => {
    const unreachableStore = setupStore(true)
    getRuntimeEnvironmentStatusMock.mockRejectedValueOnce(new Error('offline'))

    await expect(
      unreachableStore
        .getState()
        .removeWorktree({ id: WORKTREE_ID, executionHostId: REMOTE_HOST_ID }, true)
    ).resolves.toEqual({ ok: false, error: COLLISION_ERROR })
    expect(worktreeRmCalls()).toHaveLength(0)
    expect(unreachableStore.getState().worktreesByRepo[REPO_ID]).toHaveLength(2)

    const repairedStore = setupStore(true)
    getRuntimeEnvironmentStatusMock.mockImplementationOnce(async () => {
      replaceRuntimeEnvironmentRevisions([{ id: ENV_ID, createdAt: 1, pairingRevision: 2 }])
      return compatibleStatus('rt-new', [WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY])
    })

    await expect(
      repairedStore
        .getState()
        .removeWorktree({ id: WORKTREE_ID, executionHostId: REMOTE_HOST_ID }, true)
    ).resolves.toEqual({ ok: false, error: COLLISION_ERROR })
    expect(getRuntimeEnvironmentStatusMock).toHaveBeenCalledTimes(2)
    expect(worktreeRmCalls()).toHaveLength(0)
    expect(repairedStore.getState().worktreesByRepo[REPO_ID]).toHaveLength(2)
  })

  it('allows a colliding paired-remote delete on a capable host, preserves hostId, pins the proof, and leaves the local twin intact', async () => {
    expect(RUNTIME_CAPABILITIES).toContain(WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY)
    const store = setupStore(true)
    getRuntimeEnvironmentStatusMock.mockResolvedValueOnce(
      compatibleStatus('rt-capable', [WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY])
    )

    const result = await store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: REMOTE_HOST_ID }, true)

    expect(result).toEqual({ ok: true })
    expect(worktreeRmCalls()).toHaveLength(1)
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: ENV_ID },
      'worktree.rm',
      expect.objectContaining({
        worktree: `id:${WORKTREE_ID}`,
        hostId: REMOTE_HOST_ID
      }),
      expect.objectContaining({
        expectedEnvironmentRuntimeId: 'rt-capable',
        expectedEnvironmentPairingRevision: 1
      })
    )
    const remaining = store.getState().worktreesByRepo[REPO_ID]
    expect(remaining).toHaveLength(1)
    expect(remaining?.[0]?.hostId).toBe('local')
  })

  it('skips capability probing for a non-colliding paired-remote delete', async () => {
    const store = setupStore(false)

    const result = await store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: REMOTE_HOST_ID }, true)

    expect(result).toEqual({ ok: true })
    expect(getRuntimeEnvironmentStatusMock).not.toHaveBeenCalled()
    expect(worktreeRmCalls()).toHaveLength(1)
  })
})
