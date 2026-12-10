// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeHostStatusSnapshot
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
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
