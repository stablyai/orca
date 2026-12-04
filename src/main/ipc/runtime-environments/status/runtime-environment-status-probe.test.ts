import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { RuntimeHostStatusOwner } from '../../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

let currentEnvironment: KnownRuntimeEnvironment
let ownerEnvironment: KnownRuntimeEnvironment
let incarnation = 1
let refreshCount = 0
let onRefresh: () => RuntimeRpcResponse<RuntimeStatus>

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: vi.fn(async () => currentEnvironment)
}))

vi.mock('../connections/runtime-environment-capability-evidence', () => ({
  getRuntimeEnvironmentCapabilityIncarnation: vi.fn(() => incarnation)
}))

vi.mock('../connections/runtime-environment-request-connections', () => ({
  withRuntimeEnvironmentStatusOwner: vi.fn(
    async (
      _userDataPath: string,
      _selector: string,
      consume: (env: KnownRuntimeEnvironment, owner: RuntimeHostStatusOwner) => unknown
    ) => {
      const owner = new RuntimeHostStatusOwner({
        environmentId: ownerEnvironment.id,
        pairingRevision: ownerEnvironment.pairingRevision ?? ownerEnvironment.createdAt,
        request: async () => {
          refreshCount += 1
          return onRefresh()
        },
        verified: () => false,
        publish: () => {}
      })
      return consume(ownerEnvironment, owner)
    }
  )
}))

vi.mock('../connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: vi.fn(() => false),
  runtimeEnvironmentManualDisconnectReason: vi.fn(() => 'Manually disconnected')
}))

vi.mock('./runtime-environment-status-diagnostics', () => ({
  attachRemoteControlDiagnostics: vi.fn((response: RuntimeRpcResponse<RuntimeStatus>) => response)
}))

vi.mock('../requests/runtime-environment-tailscale-response', () => ({
  withTailscaleHintForResponse: vi.fn((response: RuntimeRpcResponse<RuntimeStatus>) => response)
}))

import { getRuntimeEnvironmentStatus } from './runtime-environment-status-probe'
import { callRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'

function managedEnvironment(pairingRevision: number): KnownRuntimeEnvironment {
  return {
    id: 'env-pinned',
    name: 'Pinned Box',
    createdAt: 1,
    updatedAt: pairingRevision,
    lastUsedAt: null,
    pairingRevision,
    runtimeId: `runtime-${pairingRevision}`,
    endpoints: [
      {
        id: 'ws',
        kind: 'websocket',
        label: 'WebSocket',
        endpoint: 'ws://192.0.2.50:6768',
        deviceToken: `tok-${pairingRevision}`,
        publicKeyB64: 'same-host-public-key'
      }
    ],
    preferredEndpointId: 'ws',
    orcadDeployment: {
      sshTargetId: 'ssh-1',
      sshTargetGeneration: 1,
      localPort: 6768,
      remotePort: 6768
    }
  }
}

function okStatus(runtimeId: string): RuntimeRpcResponse<RuntimeStatus> {
  return {
    id: 'status.get',
    ok: true,
    result: {
      runtimeId,
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      appVersion: '1.3.0',
      liveTabCount: 0,
      liveLeafCount: 0
    },
    _meta: { runtimeId }
  }
}

beforeEach(() => {
  currentEnvironment = managedEnvironment(1)
  ownerEnvironment = currentEnvironment
  incarnation = 1
  refreshCount = 0
  onRefresh = () => okStatus('runtime-1')
})

describe('getRuntimeEnvironmentStatus pairing revision pinning', () => {
  it('refuses at admission when the pairing revision already moved on', async () => {
    currentEnvironment = managedEnvironment(2)
    ownerEnvironment = currentEnvironment

    const response = await getRuntimeEnvironmentStatus('/tmp/orca', 'env-pinned', 5_000, {
      expectedEnvironmentPairingRevision: 1
    })

    expect(response).toMatchObject({
      ok: false,
      error: { code: 'runtime_environment_changed' }
    })
    expect(refreshCount).toBe(0)
  })

  it('refuses at status-owner selection if a re-pair lands after admission', async () => {
    currentEnvironment = managedEnvironment(1)
    ownerEnvironment = managedEnvironment(2)

    const response = await getRuntimeEnvironmentStatus('/tmp/orca', 'env-pinned', 5_000, {
      expectedEnvironmentPairingRevision: 1
    })

    expect(response).toMatchObject({
      ok: false,
      error: { code: 'runtime_environment_changed' }
    })
    expect(refreshCount).toBe(0)
  })

  it('fails instead of following same-server repair when pinned, while unpinned still follows once', async () => {
    // First probe triggers a same-server SSH repair (new pairingRevision, same publicKeyB64).
    onRefresh = () => {
      if (refreshCount === 1) {
        currentEnvironment = managedEnvironment(2)
        ownerEnvironment = currentEnvironment
        incarnation += 1
        return okStatus('runtime-1')
      }
      return okStatus('runtime-2')
    }

    const pinned = await getRuntimeEnvironmentStatus('/tmp/orca', 'env-pinned', 5_000, {
      expectedEnvironmentPairingRevision: 1
    })
    expect(pinned).toMatchObject({
      ok: false,
      error: { code: 'runtime_environment_changed' }
    })
    expect(refreshCount).toBe(1)

    // Reset and verify an unpinned read still follows the same-server repair once.
    currentEnvironment = managedEnvironment(1)
    ownerEnvironment = currentEnvironment
    incarnation = 1
    refreshCount = 0

    const unpinned = await getRuntimeEnvironmentStatus('/tmp/orca', 'env-pinned', 5_000)
    expect(unpinned).toMatchObject({
      ok: true,
      result: { runtimeId: 'runtime-2' }
    })
    expect(refreshCount).toBe(2)
  })

  it('forwards expectedEnvironmentPairingRevision through generic callRuntimeEnvironment status.get routing', async () => {
    currentEnvironment = managedEnvironment(1)
    ownerEnvironment = managedEnvironment(2)

    const response = await callRuntimeEnvironment(
      '/tmp/orca',
      'env-pinned',
      'status.get',
      undefined,
      5_000,
      1
    )

    expect(response).toMatchObject({
      ok: false,
      error: { code: 'runtime_environment_changed' }
    })
    expect(refreshCount).toBe(0)
  })
})
