import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  WorkspaceCleanupCandidate,
  WorkspaceCleanupScanProgress,
  WorkspaceCleanupScanResult
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import type { WebRuntimeSubscriptionCallbacks } from '../../runtime/client/web-runtime-subscription-contract'
import { withFallback } from '../web-fallback-api'
import { setRendererUiLanguage } from '@/i18n/i18n'

const {
  subscribeMock,
  callEnvironmentEnvelopeMock,
  callRuntimeResultWithOwnerMock,
  callRuntimeRpcMock,
  manuallyDisconnected,
  sessionState
} = vi.hoisted(() => {
  const state: { activeEnvironment: { id: string } | null } = {
    activeEnvironment: { id: 'web-env-1' }
  }
  return {
    subscribeMock: vi.fn(),
    callEnvironmentEnvelopeMock: vi.fn(),
    callRuntimeResultWithOwnerMock: vi.fn(),
    callRuntimeRpcMock: vi.fn(),
    manuallyDisconnected: new Set<string>(),
    sessionState: state
  }
})

vi.mock('../../runtime/client/web-runtime-session', () => ({
  getClientForEnvironment: () => ({ subscribe: subscribeMock }),
  manuallyDisconnectedEnvironmentIds: manuallyDisconnected,
  requireActiveEnvironment: () => {
    if (!sessionState.activeEnvironment) {
      throw new Error('No active environment')
    }
    return sessionState.activeEnvironment
  }
}))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callEnvironmentEnvelope: (...args: unknown[]) => callEnvironmentEnvelopeMock(...args),
  callRuntimeResultWithOwner: (...args: unknown[]) => callRuntimeResultWithOwnerMock(...args)
}))

vi.mock('../../../runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

import { createWorkspaceCleanupApi } from './web-workspace-cleanup-api'
import { scanWorkspaceCleanupHosts } from '../../../store/slices/workspace-cleanup/workspace-cleanup-host-scan'

function makeCandidate(worktreeId: string): WorkspaceCleanupCandidate {
  return {
    worktreeId,
    repoId: 'repo-1',
    repoName: 'Repo 1',
    connectionId: null,
    executionHostId: 'local',
    displayName: 'wt',
    branch: 'feat/x',
    path: '/repo/wt',
    reasons: ['inactive'],
    blockers: [],
    lastActivityAt: 1,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null,
      finishedAgentCount: 0
    },
    git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: 1 },
    fingerprint: 'fp-1'
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  manuallyDisconnected.clear()
  sessionState.activeEnvironment = { id: 'web-env-1' }
})

afterEach(() => {
  Reflect.deleteProperty(globalThis, '__ORCA_WEB_CLIENT__')
  Reflect.deleteProperty(globalThis, 'window')
})

describe('createWorkspaceCleanupApi', () => {
  it('streams host-stamped progress and final result, then cleans up on completion', async () => {
    const unsubscribe = vi.fn()
    let callbacks: WebRuntimeSubscriptionCallbacks | null = null
    subscribeMock.mockImplementation(async (_method, _params, cb) => {
      callbacks = cb
      return { unsubscribe }
    })

    const api = createWorkspaceCleanupApi()
    const progressEvents: WorkspaceCleanupScanProgress[] = []
    const pending = api.scan({ includeAllWorkspaces: true, scanId: 'scan-stream-1' }, (progress) =>
      progressEvents.push(progress)
    )
    await vi.waitFor(() => expect(callbacks).not.toBeNull())

    const candidate = makeCandidate('repo-1::/repo/wt')
    callbacks!.onResponse({
      id: '1',
      ok: true,
      result: {
        kind: 'progress',
        progress: {
          scanId: 'scan-stream-1',
          scannedAt: 100,
          scannedWorktreeCount: 1,
          totalWorktreeCount: 2,
          candidates: [candidate],
          errors: []
        }
      },
      _meta: { runtimeId: 'rt-1' }
    })
    callbacks!.onResponse({
      id: '1',
      ok: true,
      result: {
        kind: 'result',
        result: { scannedAt: 100, candidates: [candidate], errors: [] }
      },
      _meta: { runtimeId: 'rt-1' }
    })

    const result = await pending
    expect(progressEvents).toHaveLength(1)
    expect(progressEvents[0].candidates[0].executionHostId).toBe('runtime:web-env-1')
    expect(result.candidates[0].executionHostId).toBe('runtime:web-env-1')
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(await api.cancelScan?.('scan-stream-1')).toBe(false)
  })

  it('falls back to unary scan with generous timeout, normalizes worktreeId, and honors cancelScan during fallback', async () => {
    const unsubscribe = vi.fn()
    let callbacks: WebRuntimeSubscriptionCallbacks | null = null
    subscribeMock.mockImplementation(async (_method, _params, cb) => {
      callbacks = cb
      return { unsubscribe }
    })
    let resolveUnary!: (response: RuntimeRpcResponse<WorkspaceCleanupScanResult>) => void
    callEnvironmentEnvelopeMock.mockImplementation(
      () =>
        new Promise<RuntimeRpcResponse<WorkspaceCleanupScanResult>>((resolve) => {
          resolveUnary = resolve
        })
    )

    const api = createWorkspaceCleanupApi()
    const pending = api.scan({ worktreeId: 'repo-1::/repo/wt', scanId: 'scan-fallback' })
    await vi.waitFor(() => expect(callbacks).not.toBeNull())

    callbacks!.onResponse({
      id: '1',
      ok: false,
      error: { code: 'method_not_found', message: 'Unknown method: workspaceCleanup.scanStream' },
      _meta: { runtimeId: 'rt-1' }
    })

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(callEnvironmentEnvelopeMock).toHaveBeenCalledWith(
      'web-env-1',
      'workspaceCleanup.scan',
      { worktreeIds: ['repo-1::/repo/wt'], refreshActivity: true },
      6 * 60_000
    )

    // Cancelling while the unary fallback is still pending must reject immediately and ignore late replies.
    await expect(api.cancelScan?.('scan-fallback')).resolves.toBe(true)
    await expect(pending).rejects.toThrow('Workspace cleanup scan cancelled')

    resolveUnary({
      id: '2',
      ok: true,
      result: { scannedAt: 200, candidates: [makeCandidate('repo-1::/repo/wt')], errors: [] },
      _meta: { runtimeId: 'rt-1' }
    })
  })

  it('rejects with an Error instance on RPC errors and stream disconnect, never a raw object', async () => {
    let callbacks: WebRuntimeSubscriptionCallbacks | null = null
    subscribeMock.mockImplementation(async (_method, _params, cb) => {
      callbacks = cb
      return { unsubscribe: vi.fn() }
    })

    const api = createWorkspaceCleanupApi()
    const pending = api.scan({ scanId: 'scan-err' })
    await vi.waitFor(() => expect(callbacks).not.toBeNull())

    callbacks!.onResponse({
      id: '1',
      ok: false,
      error: { code: 'internal_error', message: 'Host scan exploded' },
      _meta: { runtimeId: 'rt-1' }
    })

    const err = await pending.catch((caught: unknown) => caught)
    expect(err).toBeInstanceOf(Error)
    expect(err instanceof Error ? err.message : '').toBe('Host scan exploded')

    const disconnecting = api.scan({ scanId: 'scan-drop' })
    await vi.waitFor(() => expect(subscribeMock).toHaveBeenCalledTimes(2))
    callbacks!.onClose?.()
    await expect(disconnecting).rejects.toThrow('Workspace cleanup scan stream closed')
  })

  it('localizes the paired-server disconnect and stream-close errors', async () => {
    await setRendererUiLanguage('ja')
    try {
      const api = createWorkspaceCleanupApi()
      manuallyDisconnected.add('web-env-1')
      await expect(api.scan({ scanId: 'scan-ja-offline' })).rejects.toThrow(
        'ペアリング済みの Orca サーバーとの接続が切断されています。'
      )
      expect(subscribeMock).not.toHaveBeenCalled()

      manuallyDisconnected.clear()
      let callbacks: WebRuntimeSubscriptionCallbacks | null = null
      subscribeMock.mockImplementation(async (_method, _params, cb) => {
        callbacks = cb
        return { unsubscribe: vi.fn() }
      })
      const closing = api.scan({ scanId: 'scan-ja-close' })
      await vi.waitFor(() => expect(callbacks).not.toBeNull())
      callbacks!.onClose?.()
      await expect(closing).rejects.toThrow(
        'ワークスペースのクリーンアップスキャンのストリームが閉じられました'
      )
    } finally {
      await setRendererUiLanguage('en')
    }
  })

  it('leaves desktop-only snapshot prune hooks undefined through withFallback and returns null on cached scan errors', async () => {
    callRuntimeResultWithOwnerMock.mockRejectedValueOnce(new Error('method_not_found'))
    const api = withFallback({ workspaceCleanup: createWorkspaceCleanupApi() }, []).workspaceCleanup

    expect(api.beginRemovalSnapshotPruneBatch).toBeUndefined()
    expect(api.recordRemovalSnapshotPrune).toBeUndefined()
    expect(api.finishRemovalSnapshotPruneBatch).toBeUndefined()
    await expect(api.getCachedScan()).resolves.toBeNull()
  })

  it('scans the paired web host once without duplicating candidates via scanRemoteHost', async () => {
    const candidate = makeCandidate('repo-1::/repo/wt')
    subscribeMock.mockImplementation(
      async (_method, _params, cb: WebRuntimeSubscriptionCallbacks) => {
        queueMicrotask(() => {
          cb.onResponse({
            id: '1',
            ok: true,
            result: {
              kind: 'result',
              result: { scannedAt: 500, candidates: [candidate], errors: [] }
            },
            _meta: { runtimeId: 'rt-1' }
          })
        })
        return { unsubscribe: vi.fn() }
      }
    )

    Reflect.set(globalThis, '__ORCA_WEB_CLIENT__', true)
    Reflect.set(globalThis, 'window', {
      __ORCA_WEB_CLIENT__: true,
      api: { workspaceCleanup: createWorkspaceCleanupApi() }
    })

    const result = await scanWorkspaceCleanupHosts(
      { includeAllWorkspaces: true, scanId: 'scan-web-once' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host scan reads only runtimeEnvironments and repos.
      {
        runtimeEnvironments: [{ id: 'web-env-1' }],
        repos: [{ id: 'repo-1', executionHostId: 'runtime:web-env-1', path: '/repo' }]
      } as unknown as Parameters<typeof scanWorkspaceCleanupHosts>[1]
    )

    expect(subscribeMock).toHaveBeenCalledTimes(1)
    expect(callRuntimeRpcMock).not.toHaveBeenCalled()
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0].executionHostId).toBe('runtime:web-env-1')
  })
})
