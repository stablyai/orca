// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  runtimeEnvironmentStatusFromSnapshot,
  runtimeHostStatusFailure,
  type RuntimeHostStatusResponse,
  type RuntimeHostStatusSnapshot
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { RuntimeHostStatusOwner } from '../../../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { useStructuredAgentSessionHostCapabilityState } from './structured-agent-session-host-capability'

const ENVIRONMENT_ID = 'remote-host-1'
const TARGET = { kind: 'environment', environmentId: ENVIRONMENT_ID } as const

const VERIFIED_STATUS: RuntimeStatus = {
  runtimeId: 'runtime-1',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: 1,
  liveTabCount: 1,
  liveLeafCount: 1,
  capabilities: [AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY]
}

const VERIFIED_RESPONSE: RuntimeHostStatusResponse = {
  id: 'status.get',
  ok: true,
  result: VERIFIED_STATUS,
  _meta: { runtimeId: VERIFIED_STATUS.runtimeId }
}

function setHostSnapshot(snapshot: Partial<RuntimeHostStatusSnapshot>): void {
  const full: RuntimeHostStatusSnapshot = {
    environmentId: ENVIRONMENT_ID,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    status: VERIFIED_STATUS,
    verification: 'verified',
    transport: 'ready',
    ...snapshot
  }
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      [ENVIRONMENT_ID, runtimeEnvironmentStatusFromSnapshot(full)]
    ])
  })
}

function readCapability() {
  return renderHook(() =>
    useStructuredAgentSessionHostCapabilityState(
      TARGET,
      AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
      true
    )
  ).result.current
}

afterEach(() => {
  cleanup()
  useAppStore.setState({ runtimeStatusByEnvironmentId: new Map() })
})

it('preserves last verified capability across transient checking and unavailable snapshots, but clears it when unverified or revoked', () => {
  setHostSnapshot({ verification: 'checking', transport: 'connecting', status: VERIFIED_STATUS })
  expect(readCapability()).toBe('supported')

  setHostSnapshot({
    verification: 'unavailable',
    transport: 'disconnected',
    status: VERIFIED_STATUS
  })
  expect(readCapability()).toBe('supported')

  setHostSnapshot({ verification: 'checking', transport: 'connecting', status: null })
  expect(readCapability()).toBe('unknown')

  setHostSnapshot({
    verification: 'blocked',
    blockedReason: 'access-revoked',
    transport: 'disconnected',
    status: VERIFIED_STATUS
  })
  expect(readCapability()).toBe('unknown')

  setHostSnapshot({
    verification: 'verified',
    retired: true,
    transport: 'disconnected',
    status: VERIFIED_STATUS
  })
  expect(readCapability()).toBe('unknown')
})

it('clears prior verified status on explicit refusal so reconnect does not restore capability until re-verified', async () => {
  const queue: (() => Promise<RuntimeHostStatusResponse>)[] = []
  const owner = new RuntimeHostStatusOwner({
    environmentId: ENVIRONMENT_ID,
    pairingRevision: 1,
    request: () => {
      const next = queue.shift()
      if (!next) {
        throw new Error('unexpected status probe')
      }
      return next()
    },
    verified: () => false,
    publish: (snapshot) => {
      useAppStore.setState({
        runtimeStatusByEnvironmentId: new Map([
          [ENVIRONMENT_ID, runtimeEnvironmentStatusFromSnapshot(snapshot)]
        ])
      })
    }
  })

  try {
    queue.push(async () => VERIFIED_RESPONSE)
    await owner.refresh()
    expect(owner.read().verification).toBe('verified')
    expect(readCapability()).toBe('supported')

    queue.push(async () =>
      runtimeHostStatusFailure('protocol_version_mismatch', 'Protocol version mismatch')
    )
    await owner.refresh({ force: true })
    expect(owner.read().verification).toBe('blocked')
    expect(owner.read().status).toBeNull()
    expect(readCapability()).toBe('unknown')

    let resolveAfterRefusal!: (response: RuntimeHostStatusResponse) => void
    queue.push(
      () =>
        new Promise<RuntimeHostStatusResponse>((resolve) => {
          resolveAfterRefusal = resolve
        })
    )
    const reconnectAfterRefusal = owner.refresh({ reconnect: true })
    expect(owner.read().verification).toBe('checking')
    expect(owner.read().status).toBeNull()
    expect(readCapability()).toBe('unknown')

    resolveAfterRefusal(runtimeHostStatusFailure('runtime_unavailable', 'Transient disconnect'))
    await reconnectAfterRefusal
    expect(owner.read().verification).toBe('unavailable')
    expect(owner.read().status).toBeNull()
    expect(readCapability()).toBe('unknown')

    queue.push(async () => VERIFIED_RESPONSE)
    await owner.refresh({ force: true })
    expect(owner.read().verification).toBe('verified')
    expect(owner.read().status).toEqual(VERIFIED_STATUS)
    expect(readCapability()).toBe('supported')

    queue.push(async () => runtimeHostStatusFailure('runtime_unavailable', 'Transient disconnect'))
    await owner.refresh({ force: true })
    expect(owner.read().verification).toBe('unavailable')
    expect(owner.read().status).toEqual(VERIFIED_STATUS)
    expect(readCapability()).toBe('supported')

    let resolveAfterTransient!: (response: RuntimeHostStatusResponse) => void
    queue.push(
      () =>
        new Promise<RuntimeHostStatusResponse>((resolve) => {
          resolveAfterTransient = resolve
        })
    )
    const reconnectAfterTransient = owner.refresh({ reconnect: true })
    expect(owner.read().verification).toBe('checking')
    expect(owner.read().status).toEqual(VERIFIED_STATUS)
    expect(readCapability()).toBe('supported')

    resolveAfterTransient(VERIFIED_RESPONSE)
    await reconnectAfterTransient
  } finally {
    owner.dispose()
  }
})
