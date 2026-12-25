import { describe, expect, it } from 'vitest'
import type { AiVaultListResult } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { boundHostList } from '@/components/host-picker/bounded-host-list'
import {
  authoritativeAiVaultScan,
  createAiVaultAppliedScanBuilder,
  resolveNextAppliedAiVaultScan,
  type AiVaultAppliedScan
} from '../scanning/ai-vault-applied-scan'
import { createHostHistoryStore } from './ai-vault-host-history-memory'
import {
  connectedRuntimeHostKey,
  forgetHostAfterSessionDelete,
  partitionAiVaultHostScopeOptions,
  reconcileHostsWithHistory,
  type AiVaultAuthoritativeScan,
  type AiVaultHostMenuDeleteContext,
  type AiVaultHostMenuSessionRef
} from './ai-vault-host-menu'
import { aiVaultHostScopeSearchText, type AiVaultHostScopeOption } from './ai-vault-host-scope'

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

  it('evicts the host when evaluated with the start-time delete context after switching host filters mid-delete', () => {
    const known = new Set<ExecutionHostId>([boxA])
    const capturedAtStart: AiVaultHostMenuDeleteContext = {
      executionHostScope: boxA,
      hostWide: true,
      authoritativeScan: makeScan({ sessions: [sessionA1] }),
      loadedSessionLimit: 250,
      observationSeq: 1
    }
    const postSwitchContext: AiVaultHostMenuDeleteContext = {
      executionHostScope: LOCAL_EXECUTION_HOST_ID,
      hostWide: true,
      authoritativeScan: makeScan({ sessions: [localSession] }),
      loadedSessionLimit: 250,
      observationSeq: 2
    }

    expect(
      forgetHostAfterSessionDelete(known, {
        deletedSession: sessionA1,
        ...postSwitchContext
      })
    ).toBe(known)
    expect([
      ...forgetHostAfterSessionDelete(known, {
        deletedSession: sessionA1,
        ...capturedAtStart
      })
    ]).toEqual([])
  })
})

describe('createHostHistoryStore delete/refresh races', () => {
  const boxA: ExecutionHostId = 'runtime:box-a'
  const sessionA1: AiVaultHostMenuSessionRef = { id: 'a-1', executionHostId: boxA }
  const sessionA2: AiVaultHostMenuSessionRef = { id: 'a-2', executionHostId: boxA }
  const localSession: AiVaultHostMenuSessionRef = {
    id: 'local-1',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }

  it('does not evict a host from an older captured delete scan after a newer refresh observes another session and scope switches to Local', () => {
    const store = createHostHistoryStore()
    const initialScan = makeScan({ sessions: [sessionA1] })
    const capturedSeq = store.syncHostsWithHistory({
      sessions: [sessionA1],
      executionHostScope: boxA,
      hostWide: true,
      authoritativeScan: initialScan,
      loadedSessionLimit: 250
    })
    const capturedContext: AiVaultHostMenuDeleteContext = {
      executionHostScope: boxA,
      hostWide: true,
      authoritativeScan: initialScan,
      loadedSessionLimit: 250,
      observationSeq: capturedSeq
    }

    // While deletion of a-1 is pending, a refresh observes a-2 on boxA.
    store.syncHostsWithHistory({
      sessions: [sessionA1, sessionA2],
      executionHostScope: boxA,
      hostWide: true,
      authoritativeScan: makeScan({ sessions: [sessionA1, sessionA2] }),
      loadedSessionLimit: 250
    })
    // A narrower workspace-filtered scan on boxA must not erase evidence of a-2 either.
    store.syncHostsWithHistory({
      sessions: [sessionA1],
      executionHostScope: boxA,
      hostWide: false,
      authoritativeScan: makeScan({ sessions: [sessionA1] }),
      loadedSessionLimit: 250
    })
    // Then the user switches to Local and Local's scan settles.
    store.syncHostsWithHistory({
      sessions: [localSession],
      executionHostScope: LOCAL_EXECUTION_HOST_ID,
      hostWide: true,
      authoritativeScan: makeScan({ sessions: [localSession] }),
      loadedSessionLimit: 250
    })

    // Deleting a-1 finishes with the older start-time snapshot: boxA must remain remembered.
    store.recordDeletedSession({
      deletedSession: sessionA1,
      ...capturedContext
    })

    expect([...store.getSnapshot().hosts]).toEqual([boxA, LOCAL_EXECUTION_HOST_ID])
  })

  it('still evicts a host after switching to Local mid-delete when no newer live session was observed', () => {
    const store = createHostHistoryStore()
    const initialScan = makeScan({ sessions: [sessionA1] })
    const capturedSeq = store.syncHostsWithHistory({
      sessions: [sessionA1],
      executionHostScope: boxA,
      hostWide: true,
      authoritativeScan: initialScan,
      loadedSessionLimit: 250
    })
    const capturedContext: AiVaultHostMenuDeleteContext = {
      executionHostScope: boxA,
      hostWide: true,
      authoritativeScan: initialScan,
      loadedSessionLimit: 250,
      observationSeq: capturedSeq
    }

    // Re-observing only the session being deleted before switching to Local must not block eviction.
    store.syncHostsWithHistory({
      sessions: [sessionA1],
      executionHostScope: boxA,
      hostWide: true,
      authoritativeScan: makeScan({ sessions: [sessionA1] }),
      loadedSessionLimit: 250
    })
    store.syncHostsWithHistory({
      sessions: [localSession],
      executionHostScope: LOCAL_EXECUTION_HOST_ID,
      hostWide: true,
      authoritativeScan: makeScan({ sessions: [localSession] }),
      loadedSessionLimit: 250
    })

    store.recordDeletedSession({
      deletedSession: sessionA1,
      ...capturedContext
    })

    expect([...store.getSnapshot().hosts]).toEqual([LOCAL_EXECUTION_HOST_ID])
  })
})

describe('authoritativeAiVaultScan', () => {
  const boxA: ExecutionHostId = 'runtime:box-a'
  const scopeKey = `${boxA}\n250`
  const emptyListResult: AiVaultListResult = {
    sessions: [],
    issues: [],
    scannedAt: '2026-12-26T00:00:00.000Z'
  }

  it('excludes cached replays with non-empty scannedAt and promotes identical fresh scans to authoritative', () => {
    const cachedReplay: AiVaultAppliedScan = {
      result: emptyListResult,
      limit: 250,
      scopeKey,
      scopeOnly: false
    }
    const known = new Set<ExecutionHostId>([boxA])

    expect(authoritativeAiVaultScan(cachedReplay, scopeKey, null)).toBeNull()
    expect(
      reconcileHostsWithHistory(known, {
        sessions: cachedReplay.result.sessions,
        executionHostScope: boxA,
        hostWide: true,
        authoritativeScan: authoritativeAiVaultScan(cachedReplay, scopeKey, null),
        loadedSessionLimit: cachedReplay.limit
      })
    ).toBe(known)

    const promoted = resolveNextAppliedAiVaultScan(cachedReplay, {
      result: { ...emptyListResult, sessions: [], issues: [] },
      limit: 250,
      scopeKey,
      scopeOnly: false,
      scanned: true
    })
    expect(promoted).not.toBe(cachedReplay)
    expect(promoted.scanned).toBe(true)
    expect(promoted.result).toBe(cachedReplay.result)

    const authoritative = authoritativeAiVaultScan(promoted, scopeKey, null)
    expect(authoritative).toBe(cachedReplay.result)
    expect([
      ...reconcileHostsWithHistory(known, {
        sessions: promoted.result.sessions,
        executionHostScope: boxA,
        hostWide: true,
        authoritativeScan: authoritative,
        loadedSessionLimit: promoted.limit
      })
    ]).toEqual([])
  })

  it('preserves wslReaderPreparing and empty-vs-settled scannedAt transitions on identical row sets', () => {
    const known = new Set<ExecutionHostId>([boxA])
    const cachedReplay: AiVaultAppliedScan = {
      result: emptyListResult,
      limit: 250,
      scopeKey,
      scopeOnly: false
    }

    // Fresh scan with identical empty rows and wslReaderPreparing: true must not lose the flag.
    const preparingScan = resolveNextAppliedAiVaultScan(cachedReplay, {
      result: { ...emptyListResult, sessions: [], issues: [], wslReaderPreparing: true },
      limit: 250,
      scopeKey,
      scopeOnly: false,
      scanned: true
    })
    expect(preparingScan.result.wslReaderPreparing).toBe(true)
    expect(preparingScan.result.sessions).toBe(cachedReplay.result.sessions)
    expect(
      reconcileHostsWithHistory(known, {
        sessions: preparingScan.result.sessions,
        executionHostScope: boxA,
        hostWide: true,
        authoritativeScan: authoritativeAiVaultScan(preparingScan, scopeKey, null),
        loadedSessionLimit: preparingScan.limit
      })
    ).toBe(known)

    // Subsequent clean scan with identical empty rows clears wslReaderPreparing so eviction works.
    const settledScan = resolveNextAppliedAiVaultScan(preparingScan, {
      result: { ...emptyListResult, sessions: [], issues: [] },
      limit: 250,
      scopeKey,
      scopeOnly: false,
      scanned: true
    })
    expect(settledScan.result.wslReaderPreparing).toBeUndefined()
    expect([
      ...reconcileHostsWithHistory(known, {
        sessions: settledScan.result.sessions,
        executionHostScope: boxA,
        hostWide: true,
        authoritativeScan: authoritativeAiVaultScan(settledScan, scopeKey, null),
        loadedSessionLimit: settledScan.limit
      })
    ]).toEqual([])

    // Transitioning from an un-timestamped partial result to a settled scan must preserve scannedAt.
    const partialScan: AiVaultAppliedScan = {
      result: { sessions: [], issues: [], scannedAt: '' },
      limit: 250,
      scopeKey,
      scopeOnly: false,
      stale: true
    }
    const finalFromPartial = resolveNextAppliedAiVaultScan(partialScan, {
      result: { ...emptyListResult, sessions: [], issues: [] },
      limit: 250,
      scopeKey,
      scopeOnly: false,
      scanned: true
    })
    expect(finalFromPartial.result.scannedAt).toBe(emptyListResult.scannedAt)
    expect(authoritativeAiVaultScan(finalFromPartial, scopeKey, null)).toBe(finalFromPartial.result)
  })

  it('marks only fresh scans from createAiVaultAppliedScanBuilder as scanned', () => {
    const localScopeKey = `${LOCAL_EXECUTION_HOST_ID}\n250`
    const build = createAiVaultAppliedScanBuilder(localScopeKey, {
      executionHostScope: LOCAL_EXECUTION_HOST_ID,
      scopeOnly: false,
      sessionLimit: 250
    })

    const cached = build(emptyListResult, false)
    const fresh = build(emptyListResult, true)
    expect(cached.scanned).toBeUndefined()
    expect(authoritativeAiVaultScan(cached, localScopeKey, null)).toBeNull()
    expect(fresh.scanned).toBe(true)
    expect(authoritativeAiVaultScan(fresh, localScopeKey, null)).toBe(emptyListResult)
    expect(authoritativeAiVaultScan(fresh, localScopeKey, 'scan failed')).toBeNull()
  })
})

describe('aiVaultHostScopeSearchText', () => {
  it('makes hosts past the 50-row cap reachable by host id even when labels are identical', () => {
    const folded = Array.from({ length: 55 }, (_, index) => {
      const id =
        index === 54
          ? toRuntimeExecutionHostId('wsl:Ubuntu-55')
          : toRuntimeExecutionHostId(`env-${String(index + 1).padStart(3, '0')}`)
      const option: AiVaultHostScopeOption = { id, label: 'dev' }
      return { ...option, searchText: aiVaultHostScopeSearchText(option) }
    })

    const initial = boundHostList(folded)
    expect(initial.shown).toHaveLength(50)
    expect(initial.hiddenCount).toBe(5)

    const byEnvId = boundHostList(folded, { query: 'env-053' })
    expect(optionIds(byEnvId.shown)).toEqual(['runtime:env-053'])
    expect(byEnvId.hiddenCount).toBe(0)

    const byDecodedWslId = boundHostList(folded, { query: 'wsl:Ubuntu-55' })
    expect(optionIds(byDecodedWslId.shown)).toEqual([toRuntimeExecutionHostId('wsl:Ubuntu-55')])
    expect(byDecodedWslId.hiddenCount).toBe(0)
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
