import { expect, it, vi } from 'vitest'
import type { KnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { SshConnection } from '../../ssh/connection/ssh-connection'
import {
  environmentForwardChecks,
  forwardToVerifiedOrcad,
  verifyExistingOrcadForward,
  type OrcadManagedTunnelTargeting
} from './orcad-managed-tunnel-target'

it('refuses a non-serving forwarding repair without waking the host or retaining a forward', async () => {
  const target: SshTarget = {
    id: 'ssh',
    label: 'Test host',
    host: 'test.invalid',
    port: 22,
    username: 'orca'
  }
  const connection = new SshConnection(target, {
    onStateChange: () => {},
    onCredentialRequest: async () => null
  })
  const environment: KnownRuntimeEnvironment = {
    id: 'test-host',
    name: 'Test host',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    preferredEndpointId: 'tunnel',
    endpoints: [
      {
        id: 'tunnel',
        kind: 'websocket',
        label: 'SSH',
        endpoint: 'ws://localhost:3000',
        deviceToken: 'unused',
        publicKeyB64: 'unused'
      }
    ]
  }
  const opened = new Set<string>()
  const forwards = {
    addForward: async (
      _id: string,
      _connection: SshConnection,
      localPort: number,
      remoteHost: string,
      remotePort: number
    ) => {
      const id = String(remotePort)
      opened.add(id)
      return { id, connectionId: 'ssh', localPort, remoteHost, remotePort }
    },
    removeForwardAndWait: async (id: string) => {
      opened.delete(id)
      return null
    }
  }
  const targeting: OrcadManagedTunnelTargeting = {
    resolveRemotePort: vi.fn().mockResolvedValueOnce(3100).mockResolvedValueOnce(3200),
    verifyIdentity: vi
      .fn()
      .mockResolvedValueOnce({ verdict: 'foreign', detail: 'Wrong port' })
      .mockResolvedValueOnce({ verdict: 'unreachable', detail: 'Server is not answering' }),
    wakeStoppedServer: async () => {
      throw new Error('A forwarding repair tried to launch a server')
    }
  }
  const checks = await environmentForwardChecks(
    targeting,
    { environment, target, connection },
    true
  )
  const args = {
    ...checks,
    targetId: 'ssh',
    connection,
    forwards,
    localPort: 3000,
    label: 'Orca',
    stillCurrent: () => true
  }
  await expect(forwardToVerifiedOrcad(args)).rejects.toThrow('Server is not answering')
  expect(opened.size).toBe(0)

  const verify = async () => ({ verdict: 'verified' as const })
  for (const disconnectAt of [1, 2]) {
    let checked = 0
    await expect(
      forwardToVerifiedOrcad({
        ...args,
        verify,
        stillCurrent: () => {
          checked += 1
          if (checked === disconnectAt) {
            throw new Error('Disconnected')
          }
          return true
        }
      })
    ).rejects.toThrow('Disconnected')
    expect(opened.size).toBe(0)
  }

  const active = await forwards.addForward('ssh', connection, 3000, 'localhost', 3100)
  await expect(verifyExistingOrcadForward(active, { ...checks, verify }, () => true)).resolves.toBe(
    true
  )
  await expect(
    verifyExistingOrcadForward(
      active,
      { ...checks, verify: async () => ({ verdict: 'foreign', detail: 'Wrong port' }) },
      () => true
    )
  ).resolves.toBe(false)
  expect(opened).toEqual(new Set(['3100']))
})
