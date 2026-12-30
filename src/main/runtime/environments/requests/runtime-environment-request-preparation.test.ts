import { expect, it, vi } from 'vitest'
import { wslHostRuntimeCallGuard } from '../../../wsl/host-lifecycle/wsl-host-gate'

const prepareManagedRuntimeRequest = vi.hoisted(() => vi.fn())
const environment = {
  id: 'wsl:orca-lab',
  name: 'orca-lab',
  createdAt: 1,
  updatedAt: 1,
  pairedDeviceId: 'device',
  lastUsedAt: null,
  runtimeId: 'runtime-1',
  pairingRevision: 1,
  endpoints: [
    {
      id: 'endpoint',
      kind: 'websocket' as const,
      label: 'WSL',
      endpoint: 'ws://127.0.0.1:1',
      deviceToken: 'token'
    }
  ],
  preferredEndpointId: 'endpoint'
}

vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  prepareManagedRuntimeRequest
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: vi.fn(async () => environment)
}))

import { prepareFencedRuntimeRequest } from './runtime-environment-request-preparation'

it.each([
  ['worktree.create', 'parked'],
  ['agent.launch', 'unavailable']
] as const)(
  'marks a real WSL %s preparation refusal before the exact mutation was sent',
  async (method, reason) => {
    prepareManagedRuntimeRequest.mockRejectedValueOnce(
      wslHostRuntimeCallGuard('The WSL host is stopped.', reason)
    )

    await expect(
      prepareFencedRuntimeRequest(
        '/profile',
        environment.id,
        method,
        { wake: true, personAsked: true },
        { pairingRevision: 1, runtimeId: 'runtime-1' }
      )
    ).rejects.toMatchObject({
      code: 'remote_runtime_unavailable',
      data: { requestSent: false }
    })
  }
)

it('preserves an arbitrary preparation failure without claiming the mutation was unsent', async () => {
  const failure = new Error('unexpected preparation failure')
  prepareManagedRuntimeRequest.mockRejectedValueOnce(failure)

  await expect(
    prepareFencedRuntimeRequest(
      '/profile',
      environment.id,
      'worktree.create',
      { wake: true, personAsked: true },
      { pairingRevision: 1, runtimeId: 'runtime-1' }
    )
  ).rejects.toBe(failure)
})

it('does not add mutation custody to a WSL status read', async () => {
  const refusal = wslHostRuntimeCallGuard('The WSL host is stopped.', 'parked')
  prepareManagedRuntimeRequest.mockRejectedValueOnce(refusal)

  await expect(
    prepareFencedRuntimeRequest(
      '/profile',
      environment.id,
      'status.get',
      { wake: false, personAsked: false },
      { pairingRevision: 1, runtimeId: 'runtime-1' }
    )
  ).rejects.toBe(refusal)
})
