import { expect, it, vi } from 'vitest'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'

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

it.each(['worktree.create', 'agent.launch'])(
  'marks a WSL preparation refusal before the exact %s mutation was sent',
  async (method) => {
    prepareManagedRuntimeRequest.mockRejectedValueOnce(
      new RemoteRuntimeClientError('remote_runtime_unavailable', 'The WSL host is stopped.')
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
