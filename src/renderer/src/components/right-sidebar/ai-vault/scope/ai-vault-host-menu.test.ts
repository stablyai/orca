import { describe, expect, it } from 'vitest'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  connectedRuntimeHostKey,
  forgetHostAfterSessionDelete,
  partitionAiVaultHostScopeOptions,
  reconcileHostsWithHistory,
  type AiVaultAuthoritativeScan,
  type AiVaultHostMenuSessionRef
} from './ai-vault-host-menu'
import type { AiVaultHostScopeOption } from './ai-vault-host-scope'

function optionIds(options: readonly AiVaultHostScopeOption[]): string[] {
  return options.map((option) => option.id)
}

function runtimeEntry(
  environmentId: string,
  options: {
    verification?: 'checking' | 'verified' | 'unavailable' | 'blocked'
    transport?: 'unknown' | 'connecting' | 'ready' | 'disconnected'
    graphStatus?: RuntimeStatus['graphStatus']
    desktopWindowStatus?: RuntimeStatus['desktopWindowStatus']
  } = {}
): RuntimeEnvironmentStatus {
  const verification = options.verification ?? 'verified'
  const transport = options.transport ?? 'ready'
  const status: RuntimeStatus | null =
    verification === 'verified'
      ? {
          runtimeId: environmentId,
          rendererGraphEpoch: 1,
          graphStatus: options.graphStatus ?? 'ready',
          authoritativeWindowId: 1,
          desktopWindowStatus: options.desktopWindowStatus ?? 'available',
          liveTabCount: 0,
          liveLeafCount: 0
        }
      : null
  return runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    status,
    verification,
    transport
  })
}

function makeScan(overrides: Partial<AiVaultAuthoritativeScan> = {}): AiVaultAuthoritativeScan {
  return {
    sessions: [],
    issues: [],
    scannedAt: '2026-12-26T00:00:00.000Z',
    ...overrides
  }
}

describe('partitionAiVaultHostScopeOptions', () => {
  const allOptions: readonly AiVaultHostScopeOption[] = [
    { id: LOCAL_EXECUTION_HOST_ID, label: 'Local Mac' },
    { id: 'ssh:active-ssh', label: 'active-ssh' },
    { id: 'runtime:connected-box', label: 'connected-box' },
    { id: 'runtime:cold-a', label: 'cold-a' },
    { id: 'runtime:history-box', label: 'history-box' },
    { id: 'runtime:selected-cold', label: 'selected-cold' },
    { id: 'runtime:cold-b', label: 'cold-b' },
    { id: ALL_EXECUTION_HOSTS_SCOPE, label: 'All hosts' }
  ]

  it('keeps local, all, active, selected, connected, and history hosts in primary and folds inactive hosts in order', () => {
    const result = partitionAiVaultHostScopeOptions(allOptions, {
      activeHostId: 'ssh:active-ssh',
      selected: 'runtime:selected-cold',
      connectedHostIds: new Set(['runtime:connected-box']),
      historyHostIds: new Set(['runtime:history-box'])
    })

    expect(optionIds(result.primaryOptions)).toEqual([
      LOCAL_EXECUTION_HOST_ID,
      'ssh:active-ssh',
      'runtime:connected-box',
      'runtime:history-box',
      'runtime:selected-cold',
      ALL_EXECUTION_HOSTS_SCOPE
    ])
    expect(optionIds(result.otherOptions)).toEqual(['runtime:cold-a', 'runtime:cold-b'])
  })

  it('returns the input options reference and empty otherOptions when every host is active or used', () => {
    const simple: readonly AiVaultHostScopeOption[] = [
      { id: LOCAL_EXECUTION_HOST_ID, label: 'Local Mac' },
      { id: 'runtime:connected-box', label: 'connected-box' },
      { id: ALL_EXECUTION_HOSTS_SCOPE, label: 'All hosts' }
    ]

    const result = partitionAiVaultHostScopeOptions(simple, {
      activeHostId: null,
      selected: LOCAL_EXECUTION_HOST_ID,
      connectedHostIds: new Set(['runtime:connected-box']),
      historyHostIds: new Set()
    })

    expect(result.primaryOptions).toBe(simple)
    expect(result.otherOptions).toEqual([])
  })

  it('matches percent-encoded and unencoded runtime host ids equivalently', () => {
    const wslOptions: readonly AiVaultHostScopeOption[] = [
      { id: LOCAL_EXECUTION_HOST_ID, label: 'Local Windows' },
      { id: 'runtime:wsl%3AUbuntu', label: 'Ubuntu' },
      { id: 'runtime:wsl%3ADebian', label: 'Debian' },
      { id: 'runtime:wsl%3AFedora', label: 'Fedora' },
      { id: ALL_EXECUTION_HOSTS_SCOPE, label: 'All hosts' }
    ]

    const result = partitionAiVaultHostScopeOptions(wslOptions, {
      activeHostId: 'runtime:wsl:Ubuntu',
      selected: LOCAL_EXECUTION_HOST_ID,
      connectedHostIds: new Set(),
      historyHostIds: new Set(['runtime:wsl:Debian'])
    })

    expect(optionIds(result.primaryOptions)).toEqual([
      LOCAL_EXECUTION_HOST_ID,
      'runtime:wsl%3AUbuntu',
      'runtime:wsl%3ADebian',
      ALL_EXECUTION_HOSTS_SCOPE
    ])
    expect(optionIds(result.otherOptions)).toEqual(['runtime:wsl%3AFedora'])
  })
})

describe('reconcileHostsWithHistory', () => {
  const boxA: ExecutionHostId = 'runtime:box-a'
  const boxB: ExecutionHostId = 'runtime:box-b'

  it('removes a host on a clean authoritative host-wide empty scan while keeping other remembered hosts', () => {
    const known = new Set<ExecutionHostId>([boxA, boxB])

    const next = reconcileHostsWithHistory(known, {
      sessions: [],
      executionHostScope: boxA,
      hostWide: true,
      authoritativeScan: makeScan({
        sessions: [],
        issues: [{ agent: 'claude', kind: 'notice', path: '', message: 'notice only' }]
      }),
      loadedSessionLimit: 250
    })

    expect([...next]).toEqual([boxB])
  })

  it('keeps remembered hosts across workspace filters, host switches, degraded scans, and depth-truncated scans', () => {
    const known = new Set<ExecutionHostId>([boxA])

    // Workspace/project filter returning 0 sessions must not evict host memory.
    expect(
      reconcileHostsWithHistory(known, {
        sessions: [],
        executionHostScope: boxA,
        hostWide: false,
        authoritativeScan: makeScan(),
        loadedSessionLimit: 250
      })
    ).toBe(known)

    // Switching host filter to Local or All must not evict boxA.
    expect(
      reconcileHostsWithHistory(known, {
        sessions: [],
        executionHostScope: LOCAL_EXECUTION_HOST_ID,
        hostWide: true,
        authoritativeScan: makeScan(),
        loadedSessionLimit: 250
      })
    ).toBe(known)
    expect(
      reconcileHostsWithHistory(known, {
        sessions: [],
        executionHostScope: ALL_EXECUTION_HOSTS_SCOPE,
        hostWide: true,
        authoritativeScan: makeScan(),
        loadedSessionLimit: 250
      })
    ).toBe(known)

    // Degraded, preparing, pending, or depth-truncated scans must not evict boxA.
    expect(
      reconcileHostsWithHistory(known, {
        sessions: [],
        executionHostScope: boxA,
        hostWide: true,
        authoritativeScan: makeScan({
          issues: [{ agent: 'claude', kind: 'host', path: 'box-a', message: 'offline' }]
        }),
        loadedSessionLimit: 250
      })
    ).toBe(known)
    expect(
      reconcileHostsWithHistory(known, {
        sessions: [],
        executionHostScope: boxA,
        hostWide: true,
        authoritativeScan: makeScan({ wslReaderPreparing: true }),
        loadedSessionLimit: 250
      })
    ).toBe(known)
    expect(
      reconcileHostsWithHistory(known, {
        sessions: [],
        executionHostScope: boxA,
        hostWide: true,
        authoritativeScan: null,
        loadedSessionLimit: 250
      })
    ).toBe(known)
    expect(
      reconcileHostsWithHistory(known, {
        sessions: [],
        executionHostScope: boxA,
        hostWide: true,
        authoritativeScan: makeScan({ hiddenRowCount: 250 }),
        loadedSessionLimit: 250
      })
    ).toBe(known)
  })

  it('does not re-add a host from stale history rows whose session was just deleted', () => {
    const deleted: AiVaultHostMenuSessionRef = { id: 's-1', executionHostId: boxA }
    const known = new Set<ExecutionHostId>()

    const next = reconcileHostsWithHistory(known, {
      sessions: [deleted],
      executionHostScope: LOCAL_EXECUTION_HOST_ID,
      hostWide: true,
      authoritativeScan: null,
      loadedSessionLimit: 250,
      deletedSessionIds: new Set([deleted.id])
    })

    expect(next).toBe(known)
  })
})

describe('forgetHostAfterSessionDelete', () => {
  const boxA: ExecutionHostId = 'runtime:box-a'
  const sessionA1: AiVaultHostMenuSessionRef = { id: 'a-1', executionHostId: boxA }
  const sessionA2: AiVaultHostMenuSessionRef = { id: 'a-2', executionHostId: boxA }
  const localSession: AiVaultHostMenuSessionRef = {
    id: 'local-1',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }

  it('evicts the host when its sole remaining session is deleted in a single-host or untruncated all-hosts scan', () => {
    const known = new Set<ExecutionHostId>([boxA])

    const afterSingleHostDelete = forgetHostAfterSessionDelete(known, {
      deletedSession: sessionA1,
      executionHostScope: boxA,
      hostWide: true,
      authoritativeScan: makeScan({ sessions: [sessionA1] }),
      loadedSessionLimit: 250
    })
    expect([...afterSingleHostDelete]).toEqual([])

    const afterAllHostsDelete = forgetHostAfterSessionDelete(known, {
      deletedSession: sessionA1,
      executionHostScope: ALL_EXECUTION_HOSTS_SCOPE,
      hostWide: true,
      authoritativeScan: makeScan({ sessions: [localSession, sessionA1] }),
      loadedSessionLimit: 250
    })
    expect([...afterAllHostsDelete]).toEqual([])
  })

  it('keeps the host when other sessions remain, when workspace-filtered, or when the scan hit its depth limit', () => {
    const known = new Set<ExecutionHostId>([boxA])

    expect(
      forgetHostAfterSessionDelete(known, {
        deletedSession: sessionA1,
        executionHostScope: boxA,
        hostWide: true,
        authoritativeScan: makeScan({ sessions: [sessionA1, sessionA2] }),
        loadedSessionLimit: 250
      })
    ).toBe(known)

    expect(
      forgetHostAfterSessionDelete(known, {
        deletedSession: sessionA1,
        executionHostScope: boxA,
        hostWide: false,
        authoritativeScan: makeScan({ sessions: [sessionA1] }),
        loadedSessionLimit: 250
      })
    ).toBe(known)

    expect(
      forgetHostAfterSessionDelete(known, {
        deletedSession: sessionA1,
        executionHostScope: ALL_EXECUTION_HOSTS_SCOPE,
        hostWide: true,
        authoritativeScan: makeScan({ sessions: [sessionA1], hiddenRowCount: 249 }),
        loadedSessionLimit: 250
      })
    ).toBe(known)
  })
})

describe('connectedRuntimeHostKey', () => {
  it('returns an empty string when statuses are undefined or empty', () => {
    expect(connectedRuntimeHostKey(undefined)).toBe('')
    expect(connectedRuntimeHostKey(new Map())).toBe('')
  })

  it('keeps connected, runtime-unavailable, and workspace-window-closed hosts sorted and excludes checking or disconnected ones', () => {
    const statuses = new Map<string, RuntimeEnvironmentStatus>([
      ['zeta', runtimeEntry('zeta', { verification: 'verified', transport: 'ready' })],
      [
        'wsl:ubuntu',
        runtimeEntry('wsl:ubuntu', { verification: 'unavailable', transport: 'ready' })
      ],
      [
        'alpha',
        runtimeEntry('alpha', {
          verification: 'verified',
          transport: 'ready',
          graphStatus: 'unavailable',
          desktopWindowStatus: 'openable'
        })
      ],
      [
        'checking-host',
        runtimeEntry('checking-host', { verification: 'checking', transport: 'connecting' })
      ],
      [
        'offline-host',
        runtimeEntry('offline-host', { verification: 'unavailable', transport: 'unknown' })
      ]
    ])

    expect(connectedRuntimeHostKey(statuses)).toBe(
      'runtime:alpha\nruntime:wsl%3Aubuntu\nruntime:zeta'
    )
  })
})
