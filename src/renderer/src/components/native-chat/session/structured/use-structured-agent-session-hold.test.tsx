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

const mocks = vi.hoisted(() => ({
  call: vi.fn(
    async (
      _target: RuntimeClientTarget,
      _method: string,
      _params?: { sessionId: string; holderId: string }
    ) => ({})
  )
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))

import { useStructuredAgentSessionHold } from './use-structured-agent-session-hold'

const ENV_ID = 'env-remote'
const TARGET: RuntimeClientTarget = { kind: 'environment', environmentId: ENV_ID }

function runtimeStatus(capabilities: string[]): RuntimeStatus {
  return {
    runtimeId: 'runtime-1',
    machineName: 'wsl-host',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    protocolVersion: RUNTIME_PROTOCOL_VERSION,
    capabilities
  }
}

function setHostStatus(entry?: RuntimeEnvironmentStatus): void {
  const runtimeStatusByEnvironmentId = new Map<string, RuntimeEnvironmentStatus>()
  if (entry) {
    runtimeStatusByEnvironmentId.set(ENV_ID, entry)
  }
  useAppStore.setState({
    runtimeEnvironments: [publicRuntimeEnvironment({ id: ENV_ID, name: 'wsl-host' })],
    runtimeStatusByEnvironmentId
  })
}

const initialEnvironments = useAppStore.getState().runtimeEnvironments
const initialStatuses = useAppStore.getState().runtimeStatusByEnvironmentId

describe('useStructuredAgentSessionHold', () => {
  beforeEach(() => {
    mocks.call.mockReset()
    mocks.call.mockResolvedValue({})
    setHostStatus(undefined)
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState({
      runtimeEnvironments: initialEnvironments,
      runtimeStatusByEnvironmentId: initialStatuses
    })
  })

  it('skips hold and release when the host advertises subscribe-installs-host.v1', async () => {
    setHostStatus(
      runtimeEnvironmentStatusFromSnapshot({
        environmentId: ENV_ID,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 100,
        status: runtimeStatus([AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY]),
        verification: 'verified',
        transport: 'ready'
      })
    )

    const view = renderHook(() =>
      useStructuredAgentSessionHold({
        sessionId: 'session-1',
        target: TARGET,
        surface: 'desktop-chat'
      })
    )
    await act(async () => {})
    view.unmount()
    await act(async () => {})

    expect(mocks.call).not.toHaveBeenCalled()
  })

  it('keeps legacy hold and release for hosts proven to lack subscribe-installs-host.v1', async () => {
    setHostStatus(
      runtimeEnvironmentStatusFromSnapshot({
        environmentId: ENV_ID,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 100,
        status: runtimeStatus([]),
        verification: 'verified',
        transport: 'ready'
      })
    )

    const view = renderHook(() =>
      useStructuredAgentSessionHold({
        sessionId: 'session-1',
        target: TARGET,
        surface: 'desktop-chat'
      })
    )
    await waitFor(() => {
      expect(mocks.call).toHaveBeenCalledWith(TARGET, 'agentSession.hold', {
        sessionId: 'session-1',
        holderId: expect.any(String)
      })
    })
    const holdCall = mocks.call.mock.calls.find((call) => call[1] === 'agentSession.hold')
    const holderId = holdCall?.[2]?.holderId
    expect(holderId).toEqual(expect.any(String))
    view.unmount()
    await waitFor(() => {
      expect(mocks.call).toHaveBeenCalledWith(TARGET, 'agentSession.release', {
        sessionId: 'session-1',
        holderId
      })
    })
  })

  it('waits while host status is unknown and sends legacy hold once an older host verifies', async () => {
    const view = renderHook(() =>
      useStructuredAgentSessionHold({
        sessionId: 'session-1',
        target: TARGET,
        surface: 'desktop-chat'
      })
    )
    await act(async () => {})
    expect(mocks.call).not.toHaveBeenCalled()

    act(() => {
      setHostStatus(
        runtimeEnvironmentStatusFromSnapshot({
          environmentId: ENV_ID,
          pairingRevision: 1,
          sequence: 1,
          checkedAt: 200,
          status: runtimeStatus([]),
          verification: 'verified',
          transport: 'ready'
        })
      )
    })

    await waitFor(() => {
      expect(mocks.call).toHaveBeenCalledWith(TARGET, 'agentSession.hold', {
        sessionId: 'session-1',
        holderId: expect.any(String)
      })
    })
    const holdCall = mocks.call.mock.calls.find((call) => call[1] === 'agentSession.hold')
    const holderId = holdCall?.[2]?.holderId
    expect(holderId).toEqual(expect.any(String))
    view.unmount()
    await waitFor(() => {
      expect(mocks.call).toHaveBeenCalledWith(TARGET, 'agentSession.release', {
        sessionId: 'session-1',
        holderId
      })
    })
  })
})
