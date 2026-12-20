// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

type Deferred = { promise: Promise<Record<string, never>>; resolve: () => void }

function deferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<Record<string, never>>((res) => {
    resolve = () => res({})
  })
  return { promise, resolve }
}

function targetId(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : target.environmentId
}

const harness = vi.hoisted(() => {
  const activeHolders = new Map<string, Set<string>>()
  const seenHolders = new Map<string, string[]>()
  const pendingHolds: { host: string; holderId: string; gate: Deferred }[] = []
  const releasedHolders: { host: string; holderId: string }[] = []
  const releasedUnexpected: { host: string; holderId: string }[] = []
  let deferHolds = false

  const reset = () => {
    activeHolders.clear()
    seenHolders.clear()
    pendingHolds.length = 0
    releasedHolders.length = 0
    releasedUnexpected.length = 0
    deferHolds = false
  }

  const holdersFor = (host: string): string[] => [...(activeHolders.get(host) ?? [])]
  const seenHoldersFor = (host: string): string[] => [...(seenHolders.get(host) ?? [])]

  const call = vi.fn(
    async (
      target: RuntimeClientTarget,
      method: string,
      params?: { sessionId: string; holderId: string }
    ) => {
      const host = targetId(target)
      const holderId = params?.holderId ?? ''
      if (method === 'agentSession.hold') {
        let seen = seenHolders.get(host)
        if (!seen) {
          seen = []
          seenHolders.set(host, seen)
        }
        seen.push(holderId)
        if (deferHolds) {
          const gate = deferred()
          pendingHolds.push({ host, holderId, gate })
          await gate.promise
        }
        let set = activeHolders.get(host)
        if (!set) {
          set = new Set()
          activeHolders.set(host, set)
        }
        set.add(holderId)
        return {}
      }
      if (method === 'agentSession.release') {
        const set = activeHolders.get(host)
        if (set?.delete(holderId)) {
          releasedHolders.push({ host, holderId })
        } else {
          releasedUnexpected.push({ host, holderId })
        }
        if (set && set.size === 0) {
          activeHolders.delete(host)
        }
        return {}
      }
      return {}
    }
  )

  return {
    activeHolders,
    seenHolders,
    pendingHolds,
    releasedHolders,
    releasedUnexpected,
    get deferHolds() {
      return deferHolds
    },
    set deferHolds(value: boolean) {
      deferHolds = value
    },
    reset,
    holdersFor,
    seenHoldersFor,
    call
  }
})

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: harness.call
}))

import { useStructuredAgentSessionHold } from './use-structured-agent-session-hold'

const ENV_MODERN = 'env-modern'
const ENV_LEGACY = 'env-legacy'
const ENV_REVOKED = 'env-revoked'
const ENV_RETIRED = 'env-retired'

function runtimeStatus(capabilities: string[]): RuntimeStatus {
  return {
    runtimeId: 'runtime-1',
    machineName: 'remote-host',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    protocolVersion: RUNTIME_PROTOCOL_VERSION,
    capabilities
  }
}

function setHostStatuses(entries: Record<string, RuntimeEnvironmentStatus | undefined>): void {
  const runtimeStatusByEnvironmentId = new Map<string, RuntimeEnvironmentStatus>()
  for (const [id, entry] of Object.entries(entries)) {
    if (entry) {
      runtimeStatusByEnvironmentId.set(id, entry)
    }
  }
  useAppStore.setState({
    runtimeEnvironments: [ENV_MODERN, ENV_LEGACY, ENV_REVOKED, ENV_RETIRED].map((id) =>
      publicRuntimeEnvironment({ id, name: id })
    ),
    runtimeStatusByEnvironmentId
  })
}

const initialEnvironments = useAppStore.getState().runtimeEnvironments
const initialStatuses = useAppStore.getState().runtimeStatusByEnvironmentId

describe('useStructuredAgentSessionHold', () => {
  beforeEach(() => {
    harness.reset()
    harness.call.mockClear()
    setHostStatuses({
      [ENV_MODERN]: runtimeEnvironmentStatusFromSnapshot({
        environmentId: ENV_MODERN,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 100,
        status: runtimeStatus([AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY]),
        verification: 'verified',
        transport: 'ready'
      }),
      [ENV_REVOKED]: runtimeEnvironmentStatusFromSnapshot({
        environmentId: ENV_REVOKED,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 100,
        status: null,
        verification: 'blocked',
        blockedReason: 'access-revoked',
        transport: 'disconnected'
      }),
      [ENV_RETIRED]: runtimeEnvironmentStatusFromSnapshot({
        environmentId: ENV_RETIRED,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 100,
        status: null,
        verification: 'unavailable',
        transport: 'disconnected',
        retired: true
      })
    })
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState({
      runtimeEnvironments: initialEnvironments,
      runtimeStatusByEnvironmentId: initialStatuses
    })
  })

  it('skips holds for modern and revoked/retired hosts, and drains a deferred unknown-host hold once verified modern', async () => {
    const modernView = renderHook(() =>
      useStructuredAgentSessionHold({
        sessionId: 'session-1',
        target: { kind: 'environment', environmentId: ENV_MODERN },
        surface: 'desktop-chat'
      })
    )
    const revokedView = renderHook(() =>
      useStructuredAgentSessionHold({
        sessionId: 'session-1',
        target: { kind: 'environment', environmentId: ENV_REVOKED },
        surface: 'desktop-chat'
      })
    )
    const retiredView = renderHook(() =>
      useStructuredAgentSessionHold({
        sessionId: 'session-1',
        target: { kind: 'environment', environmentId: ENV_RETIRED },
        surface: 'desktop-chat'
      })
    )
    await act(async () => {})
    modernView.unmount()
    revokedView.unmount()
    retiredView.unmount()
    await act(async () => {})

    expect(harness.activeHolders.size).toBe(0)
    expect(harness.seenHolders.size).toBe(0)
    expect(harness.releasedHolders).toEqual([])
    expect(harness.releasedUnexpected).toEqual([])

    // Unknown valid host conservatively starts a legacy hold; once it verifies modern, the deferred
    // hold must chain its release after settlement so active holders return to zero.
    harness.deferHolds = true
    const unknownView = renderHook(() =>
      useStructuredAgentSessionHold({
        sessionId: 'session-1',
        target: { kind: 'environment', environmentId: ENV_LEGACY },
        surface: 'desktop-chat'
      })
    )
    await waitFor(() => {
      expect(harness.pendingHolds).toHaveLength(1)
    })
    const unknownHolder = harness.pendingHolds[0]!

    act(() => {
      setHostStatuses({
        ...Object.fromEntries(useAppStore.getState().runtimeStatusByEnvironmentId),
        [ENV_LEGACY]: runtimeEnvironmentStatusFromSnapshot({
          environmentId: ENV_LEGACY,
          pairingRevision: 1,
          sequence: 2,
          checkedAt: 200,
          status: runtimeStatus([AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY]),
          verification: 'verified',
          transport: 'ready'
        })
      })
    })
    // Release must wait until the in-flight hold settles.
    await act(async () => {})
    expect(harness.releasedHolders).toEqual([])
    expect(harness.releasedUnexpected).toEqual([])

    unknownHolder.gate.resolve()
    await waitFor(() => {
      expect(harness.holdersFor(ENV_LEGACY)).toEqual([])
      expect(harness.releasedHolders).toEqual([
        { host: ENV_LEGACY, holderId: unknownHolder.holderId }
      ])
    })
    expect(harness.releasedUnexpected).toEqual([])
    unknownView.unmount()
  })

  it('keeps an unknown-to-legacy hold without churn and drains only the old host when switching to a modern host', async () => {
    harness.deferHolds = true
    const legacyTarget: RuntimeClientTarget = { kind: 'environment', environmentId: ENV_LEGACY }
    const view = renderHook(
      ({ target }: { target: RuntimeClientTarget }) =>
        useStructuredAgentSessionHold({
          sessionId: 'session-2',
          target,
          surface: 'desktop-chat'
        }),
      {
        initialProps: {
          target: legacyTarget
        }
      }
    )

    await waitFor(() => {
      expect(harness.pendingHolds).toHaveLength(1)
    })
    const initialHolder = harness.pendingHolds[0]!

    // Verifying the host as legacy (without subscribe-installs-host.v1) must not churn the in-flight hold:
    // the exact original holder stays pending, no second hold is issued, and no release occurs.
    act(() => {
      setHostStatuses({
        ...Object.fromEntries(useAppStore.getState().runtimeStatusByEnvironmentId),
        [ENV_LEGACY]: runtimeEnvironmentStatusFromSnapshot({
          environmentId: ENV_LEGACY,
          pairingRevision: 1,
          sequence: 2,
          checkedAt: 200,
          status: runtimeStatus([]),
          verification: 'verified',
          transport: 'ready'
        })
      })
    })
    await act(async () => {})
    expect(harness.pendingHolds).toEqual([initialHolder])
    expect(harness.holdersFor(ENV_LEGACY)).toEqual([])
    expect(harness.seenHoldersFor(ENV_LEGACY)).toEqual([initialHolder.holderId])
    expect(harness.releasedHolders).toEqual([])
    expect(harness.releasedUnexpected).toEqual([])

    // Switch to a modern host while the legacy hold is still pending.
    view.rerender({ target: { kind: 'environment', environmentId: ENV_MODERN } })
    await act(async () => {})
    expect(harness.pendingHolds).toEqual([initialHolder])
    expect(harness.holdersFor(ENV_MODERN)).toEqual([])
    expect(harness.seenHoldersFor(ENV_MODERN)).toEqual([])

    // Settling the late legacy hold must release only ENV_LEGACY and leave ENV_MODERN untouched.
    initialHolder.gate.resolve()
    await waitFor(() => {
      expect(harness.activeHolders.size).toBe(0)
      expect(harness.releasedHolders).toEqual([
        { host: ENV_LEGACY, holderId: initialHolder.holderId }
      ])
    })
    expect(harness.holdersFor(ENV_MODERN)).toEqual([])
    expect(harness.seenHoldersFor(ENV_MODERN)).toEqual([])
    expect(harness.releasedUnexpected).toEqual([])
    view.unmount()
  })
})
