import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { SshConnection } from '../../ssh/connection/ssh-connection'
import { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { SshPortForwardManager } from '../../ssh/port-forwarding/ssh-port-forward'
import { SshConnectionStore } from '../../ssh/targets/ssh-connection-store'
import { Store } from '../../persistence/loading-store/store'
import { OrcadManagedTunnelManager } from './orcad-managed-tunnel-manager'

it('replaces a forward that still listens but resets requests on the same SSH transport', async ({
  onTestFinished
}) => {
  const target: SshTarget = {
    id: 'ssh-target',
    label: 'Test server',
    host: 'test.invalid',
    port: 22,
    username: 'test',
    generation: 1,
    orcadFence: { environmentId: 'runtime' }
  }
  const directory = await mkdtemp(join(tmpdir(), 'orca-tunnel-recovery-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const callbacks = { onStateChange: () => {} }
  const connection = new SshConnection(target, callbacks)
  vi.spyOn(connection, 'getState').mockReturnValue({
    ...connection.getState(),
    status: 'connected'
  })
  const connections = new SshConnectionManager(callbacks)
  vi.spyOn(connections, 'connect').mockResolvedValue(connection)
  const store = new Store({
    dataFile: join(directory, 'profile.json'),
    serializedState: JSON.stringify({ sshTargets: [target] })
  })
  const targets = new SshConnectionStore(store)
  let resetFirstForward = false
  const forwards = new SshPortForwardManager({}, [
    {
      canHandle: () => true,
      async start(_connection, { id, connectionId, localHost, localPort, remoteHost, remotePort }) {
        const server = createServer((request, response) => {
          if (id === 'pf-1' && resetFirstForward) {
            request.socket.destroy()
          } else {
            response.end('ready')
          }
        })
        server.listen(localPort, localHost)
        await once(server, 'listening')
        const address = server.address()
        if (!address || typeof address === 'string') {
          throw new Error('Expected a TCP listener')
        }
        return {
          entry: { id, connectionId, localPort: address.port, remoteHost, remotePort },
          close: () => new Promise<void>((resolve) => server.close(() => resolve())),
          dispose: () => server.close()
        }
      }
    }
  ])
  const manager = new OrcadManagedTunnelManager({
    getConnectionManager: () => connections,
    getTargetStore: () => targets,
    forwardManager: forwards,
    probeTunnel: async (environment, timeoutMs) => {
      const port = environment.sshAccess?.localPort
      if (port === undefined) {
        return false
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/`, {
          signal: AbortSignal.timeout(timeoutMs)
        })
        return (await response.text()) === 'ready'
      } catch {
        return false
      }
    }
  })
  try {
    const port = await manager.start('runtime', target, connection, 8765)
    const environment: KnownRuntimeEnvironment = {
      id: 'runtime',
      name: 'Test runtime',
      runtimeId: 'test-runtime',
      createdAt: 0,
      updatedAt: 0,
      lastUsedAt: null,
      endpoints: [],
      preferredEndpointId: 'ssh-endpoint',
      connectionDependency: 'ssh-tunnel',
      sshAccess: {
        endpointId: 'ssh-endpoint',
        previousPreferredEndpointId: 'original-endpoint',
        sshTargetId: target.id,
        sshTargetGeneration: 1,
        localPort: port,
        remotePort: 8765
      }
    }
    const url = `http://127.0.0.1:${port}/`
    await manager.recoverStaleForward(environment, () => environment)
    expect(forwards.listForwards().map((forward) => forward.id)).toEqual(['pf-1'])

    resetFirstForward = true
    await expect(fetch(url)).rejects.toThrow()
    await Promise.all([
      manager.recoverStaleForward(environment, () => environment),
      manager.recoverStaleForward(environment, () => environment)
    ])

    expect(forwards.listForwards().map((forward) => forward.localPort)).toEqual([port])
    await expect(fetch(url).then((response) => response.text())).resolves.toBe('ready')
  } finally {
    await manager.shutdown()
  }
})
