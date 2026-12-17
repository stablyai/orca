import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeDesktopWindowStatus
} from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isWebClientLocation } from '../../../app-shell/platform/web-client-location'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import {
  hasSameRemoteAntigravitySyncTargets,
  scheduleRemoteAntigravityUsageToggleSync,
  syncRemoteAntigravityUsageToggle,
  type RemoteAntigravitySyncState
} from './remote-antigravity-usage-toggle-sync'

vi.mock('../../../runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn()
}))

vi.mock('../../../app-shell/platform/web-client-location', () => ({
  isWebClientLocation: vi.fn(() => false)
}))

function environment(
  id: string,
  extra?: Partial<PublicKnownRuntimeEnvironment>
): PublicKnownRuntimeEnvironment {
  return {
    id,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    pairingRevision: 42,
    lastUsedAt: null,
    runtimeId: `rt-${id}`,
    endpoints: [
      { id: `ws-${id}`, kind: 'websocket', label: 'WebSocket', endpoint: 'ws://127.0.0.1:9999' }
    ],
    preferredEndpointId: `ws-${id}`,
    ...extra
  }
}

function verifiedStatus(
  environmentId: string,
  desktopWindowStatus: RuntimeDesktopWindowStatus | undefined,
  authoritativeWindowId: number | null,
  pairingRevision = 42
): RuntimeEnvironmentStatus {
  const status = {
    runtimeId: `rt-${environmentId}`,
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId,
    ...(desktopWindowStatus !== undefined ? { desktopWindowStatus } : {}),
    liveTabCount: 0,
    liveLeafCount: 0
  }
  return {
    checkedAt: 1,
    status,
    snapshot: {
      environmentId,
      pairingRevision,
      sequence: 1,
      checkedAt: 1,
      status,
      verification: 'verified',
      transport: 'ready'
    }
  }
}

function focusedHostState(
  hostId: ExecutionHostId
): Pick<
  RemoteAntigravitySyncState,
  'repos' | 'worktreesByRepo' | 'activeWorktreeId' | 'activeWorkspaceExecutionHostId'
> {
  const repoId = `repo-${hostId}`
  const worktreeId = `${repoId}::/work`
  return {
    repos: [{ id: repoId, path: '/work', connectionId: null, executionHostId: hostId }],
    worktreesByRepo: {
      [repoId]: [{ id: worktreeId, repoId, hostId }]
    },
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: hostId
  }
}

function invalidArgumentError(): RuntimeRpcCallError {
  return new RuntimeRpcCallError({
    id: 'ui.set',
    ok: false,
    error: {
      code: 'invalid_argument',
      message: 'Unrecognized key: _antigravityStatusBarDefaultRestored'
    }
  })
}

describe('syncRemoteAntigravityUsageToggle', () => {
  beforeEach(() => {
    vi.mocked(callRuntimeRpc).mockReset()
    vi.mocked(isWebClientLocation).mockReset().mockReturnValue(false)
  })

  it('targets only the single focused headless host, never broadcasts to other headless hosts, and skips strict settings.update on modern hosts', async () => {
    const state: RemoteAntigravitySyncState = {
      ...focusedHostState('runtime:headless-1'),
      runtimeEnvironments: [
        environment('headless-1'),
        environment('headless-2'),
        environment('desktop-open'),
        environment('electron-serve-openable'),
        environment('wsl-1', {
          orcadDeployment: {
            kind: 'wsl',
            distro: 'Ubuntu',
            localPort: 9999,
            remotePort: 9999
          }
        })
      ],
      runtimeStatusByEnvironmentId: new Map([
        ['headless-1', verifiedStatus('headless-1', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)],
        ['headless-2', verifiedStatus('headless-2', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)],
        ['desktop-open', verifiedStatus('desktop-open', 'available', 1)],
        // Electron `orca serve` publishes HEADLESS_RUNTIME_WINDOW_ID while its desktop window stays openable.
        [
          'electron-serve-openable',
          verifiedStatus('electron-serve-openable', 'openable', HEADLESS_RUNTIME_WINDOW_ID)
        ],
        ['wsl-1', verifiedStatus('wsl-1', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)]
      ])
    }

    vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method) => {
      if (method === 'ui.get') {
        return {
          ui: {
            statusBarItems: ['claude', 'future-provider', 'ports'],
            _antigravityStatusBarDefaultRestored: true
          }
        }
      }
      return {
        ui: {
          statusBarItems: ['claude', 'future-provider', 'ports', 'antigravity'],
          _antigravityStatusBarDefaultRestored: true
        }
      }
    })

    await syncRemoteAntigravityUsageToggle(state, true)

    const calls = vi.mocked(callRuntimeRpc).mock.calls.map(([target, method, params, options]) => ({
      target,
      method,
      params,
      expectedEnvironmentPairingRevision: options?.expectedEnvironmentPairingRevision,
      expectedEnvironmentRuntimeId: options?.expectedEnvironmentRuntimeId
    }))
    expect(calls).toEqual([
      {
        target: { kind: 'environment', environmentId: 'headless-1' },
        method: 'ui.get',
        params: undefined,
        expectedEnvironmentPairingRevision: 42,
        expectedEnvironmentRuntimeId: 'rt-headless-1'
      },
      {
        target: { kind: 'environment', environmentId: 'headless-1' },
        method: 'ui.set',
        params: {
          statusBarItems: ['claude', 'future-provider', 'ports', 'antigravity'],
          _antigravityStatusBarDefaultRestored: true
        },
        expectedEnvironmentPairingRevision: 42,
        expectedEnvironmentRuntimeId: 'rt-headless-1'
      }
    ])
  })

  it('does not sync any remote host on desktop when focused on local, unfocused, WSL, non-headless desktop, or revoked hosts', async () => {
    const base: RemoteAntigravitySyncState = {
      runtimeEnvironments: [
        environment('headless-1'),
        environment('revoked-headless'),
        environment('desktop-open'),
        environment('electron-serve-openable'),
        environment('wsl-1', {
          orcadDeployment: {
            kind: 'wsl',
            distro: 'Ubuntu',
            localPort: 9999,
            remotePort: 9999
          }
        })
      ],
      runtimeStatusByEnvironmentId: new Map([
        ['headless-1', verifiedStatus('headless-1', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)],
        [
          'revoked-headless',
          {
            ...verifiedStatus('revoked-headless', 'blocked', HEADLESS_RUNTIME_WINDOW_ID),
            snapshot: {
              ...verifiedStatus('revoked-headless', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)
                .snapshot!,
              verification: 'blocked',
              blockedReason: 'access-revoked'
            }
          }
        ],
        ['desktop-open', verifiedStatus('desktop-open', 'available', 1)],
        [
          'electron-serve-openable',
          verifiedStatus('electron-serve-openable', 'openable', HEADLESS_RUNTIME_WINDOW_ID)
        ],
        ['wsl-1', verifiedStatus('wsl-1', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)]
      ])
    }

    await syncRemoteAntigravityUsageToggle({ ...base, ...focusedHostState('local') }, true)
    await syncRemoteAntigravityUsageToggle({ ...base, activeWorktreeId: null }, true)
    await syncRemoteAntigravityUsageToggle({ ...base, ...focusedHostState('runtime:wsl-1') }, true)
    await syncRemoteAntigravityUsageToggle(
      { ...base, ...focusedHostState('runtime:desktop-open') },
      true
    )
    await syncRemoteAntigravityUsageToggle(
      { ...base, ...focusedHostState('runtime:electron-serve-openable') },
      true
    )
    await syncRemoteAntigravityUsageToggle(
      { ...base, ...focusedHostState('runtime:revoked-headless') },
      true
    )

    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('records _antigravityStatusBarDefaultRestored on a first-run post-#54408 host and retries baseline items when a downgraded #54524 host drops newer items', async () => {
    const state: RemoteAntigravitySyncState = {
      ...focusedHostState('runtime:downgraded-54524'),
      runtimeEnvironments: [environment('downgraded-54524')],
      runtimeStatusByEnvironmentId: new Map([
        [
          'downgraded-54524',
          verifiedStatus('downgraded-54524', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)
        ]
      ])
    }

    let persistedItems = ['claude', 'copilot', 'antigravity', 'ports']
    vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method, params) => {
      if (method === 'ui.get') {
        return { ui: { statusBarItems: [...persistedItems] } }
      }
      if (
        method === 'ui.set' &&
        params &&
        typeof params === 'object' &&
        'statusBarItems' in params &&
        Array.isArray(params.statusBarItems)
      ) {
        const incoming = params.statusBarItems.filter(
          (item): item is string => typeof item === 'string'
        )
        // Simulate #54524 tolerateUnknownValues dropping statusBarItems when 'copilot' is present.
        if (!incoming.includes('copilot')) {
          persistedItems = incoming
        }
        return {
          ui: { statusBarItems: [...persistedItems], _antigravityStatusBarDefaultRestored: true }
        }
      }
      return { ui: { statusBarItems: [...persistedItems] } }
    })

    await syncRemoteAntigravityUsageToggle(state, false)

    expect(persistedItems).toEqual(['claude', 'ports'])
    expect(
      vi.mocked(callRuntimeRpc).mock.calls.map(([, method, params]) => ({ method, params }))
    ).toEqual([
      { method: 'ui.get', params: undefined },
      {
        method: 'ui.set',
        params: {
          statusBarItems: ['claude', 'copilot', 'ports'],
          _antigravityStatusBarDefaultRestored: true
        }
      },
      {
        method: 'ui.set',
        params: {
          statusBarItems: ['claude', 'ports'],
          _antigravityStatusBarDefaultRestored: true
        }
      }
    ])
  })

  it('only sends legacy antigravityUsageEnabled: false (never unconfirmed true) on pre-#54408 v1.4.287 hosts even if ui.get echoes a rolled-back restored flag', async () => {
    const state: RemoteAntigravitySyncState = {
      ...focusedHostState('runtime:legacy-1-4-287'),
      runtimeEnvironments: [environment('legacy-1-4-287')],
      runtimeStatusByEnvironmentId: new Map([
        ['legacy-1-4-287', verifiedStatus('legacy-1-4-287', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)]
      ])
    }

    let remoteItems = ['claude', 'codex']
    vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method, params) => {
      if (method === 'ui.get') {
        // Rolled-back v1.4.287 still echoes unknown persisted UI keys on ui.get while rejecting them on ui.set.
        return {
          ui: { statusBarItems: [...remoteItems], _antigravityStatusBarDefaultRestored: true }
        }
      }
      if (
        method === 'ui.set' &&
        params &&
        typeof params === 'object' &&
        '_antigravityStatusBarDefaultRestored' in params
      ) {
        throw invalidArgumentError()
      }
      if (
        method === 'ui.set' &&
        params &&
        typeof params === 'object' &&
        'statusBarItems' in params &&
        Array.isArray(params.statusBarItems)
      ) {
        remoteItems = params.statusBarItems.filter(
          (item): item is string => typeof item === 'string'
        )
      }
      return { ok: true }
    })

    // Enabling never sends unconfirmed settings.update({ antigravityUsageEnabled: true }).
    await syncRemoteAntigravityUsageToggle(state, true)
    expect(
      vi.mocked(callRuntimeRpc).mock.calls.map(([, method, params]) => ({ method, params }))
    ).toEqual([
      { method: 'ui.get', params: undefined },
      {
        method: 'ui.set',
        params: {
          statusBarItems: ['claude', 'codex', 'antigravity'],
          _antigravityStatusBarDefaultRestored: true
        }
      },
      {
        method: 'ui.set',
        params: { statusBarItems: ['claude', 'codex', 'antigravity'] }
      }
    ])

    // Disabling sends settings.update({ antigravityUsageEnabled: false }) alongside statusBarItems.
    vi.mocked(callRuntimeRpc).mockClear()
    await syncRemoteAntigravityUsageToggle(state, false)
    expect(
      vi.mocked(callRuntimeRpc).mock.calls.map(([, method, params]) => ({ method, params }))
    ).toEqual([
      { method: 'ui.get', params: undefined },
      {
        method: 'ui.set',
        params: {
          statusBarItems: ['claude', 'codex'],
          _antigravityStatusBarDefaultRestored: true
        }
      },
      {
        method: 'ui.set',
        params: { statusBarItems: ['claude', 'codex'] }
      },
      {
        method: 'settings.update',
        params: { antigravityUsageEnabled: false }
      }
    ])
  })

  it('serializes rapid OFF->ON toggles per host and pins the click-time pairing revision', async () => {
    const state: RemoteAntigravitySyncState = {
      ...focusedHostState('runtime:headless-1'),
      runtimeEnvironments: [environment('headless-1', { pairingRevision: 10 })],
      runtimeStatusByEnvironmentId: new Map([
        ['headless-1', verifiedStatus('headless-1', 'blocked', HEADLESS_RUNTIME_WINDOW_ID, 10)]
      ])
    }

    let remoteItems = ['claude', 'antigravity']
    const writtenSnapshots: string[][] = []
    const seenRevisions: (number | undefined)[] = []
    const firstUiGet = Promise.withResolvers<{ ui: { statusBarItems: string[] } }>()
    let uiGetCount = 0

    vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method, params, options) => {
      seenRevisions.push(options?.expectedEnvironmentPairingRevision)
      if (method === 'ui.get') {
        uiGetCount += 1
        if (uiGetCount === 1) {
          return firstUiGet.promise
        }
        return { ui: { statusBarItems: [...remoteItems] } }
      }
      if (method === 'ui.set') {
        if (
          params &&
          typeof params === 'object' &&
          'statusBarItems' in params &&
          Array.isArray(params.statusBarItems)
        ) {
          remoteItems = params.statusBarItems.filter(
            (item): item is string => typeof item === 'string'
          )
          writtenSnapshots.push([...remoteItems])
        }
        return { ui: { statusBarItems: [...remoteItems] } }
      }
      return {}
    })

    const offSync = syncRemoteAntigravityUsageToggle(state, false)
    const onSync = syncRemoteAntigravityUsageToggle(state, true)
    firstUiGet.resolve({ ui: { statusBarItems: [...remoteItems] } })
    await Promise.all([offSync, onSync])

    expect(writtenSnapshots).toEqual([['claude'], ['claude', 'antigravity']])
    expect(seenRevisions).toEqual([10, 10, 10, 10])
  })

  it('drops paired-browser follow-up reconciliation if the active host changes while ui.set is in flight', async () => {
    vi.mocked(isWebClientLocation).mockReturnValue(true)
    let currentState: RemoteAntigravitySyncState & { statusBarItems: StatusBarItem[] } = {
      statusBarItems: ['claude'],
      runtimeEnvironments: [environment('host-a', { pairingRevision: 10 })],
      runtimeStatusByEnvironmentId: new Map([
        ['host-a', verifiedStatus('host-a', 'available', 1, 10)]
      ])
    }
    const pendingPersist = Promise.withResolvers<void>()
    const scheduled = scheduleRemoteAntigravityUsageToggleSync(
      () => currentState,
      pendingPersist.promise,
      false
    )

    // Switch browser to host-b before window.api.ui.set settles.
    currentState = {
      statusBarItems: ['claude'],
      runtimeEnvironments: [environment('host-b', { pairingRevision: 20 })],
      runtimeStatusByEnvironmentId: new Map([
        ['host-b', verifiedStatus('host-b', 'available', 1, 20)]
      ])
    }
    pendingPersist.resolve()
    await scheduled

    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })
})

describe('hasSameRemoteAntigravitySyncTargets', () => {
  beforeEach(() => {
    vi.mocked(isWebClientLocation).mockReset().mockReturnValue(false)
  })

  const hosts: Pick<
    RemoteAntigravitySyncState,
    'runtimeEnvironments' | 'runtimeStatusByEnvironmentId'
  > = {
    runtimeEnvironments: [environment('headless-1'), environment('headless-2')],
    runtimeStatusByEnvironmentId: new Map([
      ['headless-1', verifiedStatus('headless-1', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)],
      ['headless-2', verifiedStatus('headless-2', 'blocked', HEADLESS_RUNTIME_WINDOW_ID)]
    ])
  }

  it('tells an undo whether focus moved to another headless host since the hide', () => {
    const onFirst = { ...focusedHostState('runtime:headless-1'), ...hosts }
    const onSecond = { ...focusedHostState('runtime:headless-2'), ...hosts }
    const onLocal = { ...focusedHostState('local'), ...hosts }

    expect(hasSameRemoteAntigravitySyncTargets(onFirst, { ...onFirst })).toBe(true)
    expect(hasSameRemoteAntigravitySyncTargets(onLocal, { ...onLocal })).toBe(true)
    expect(hasSameRemoteAntigravitySyncTargets(onFirst, onSecond)).toBe(false)
    expect(hasSameRemoteAntigravitySyncTargets(onFirst, onLocal)).toBe(false)
  })
})
