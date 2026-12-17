import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { SshConnection } from '../../ssh/connection/ssh-connection'
import { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { SshPortForwardManager } from '../../ssh/port-forwarding/ssh-port-forward'
import { SshConnectionStore } from '../../ssh/targets/ssh-connection-store'
import { Store } from '../../persistence/loading-store/store'
import { OrcadManagedTunnelManager } from './orcad-managed-tunnel-manager'

async function readThroughForward(port: number, timeoutMs = 3_000): Promise<string> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/`, { handshakeTimeout: timeoutMs })
  try {
    const [message] = await once(socket, 'message')
    if (!Buffer.isBuffer(message)) {
      throw new Error('Expected a WebSocket message')
    }
    return message.toString()
  } finally {
    socket.terminate()
  }
}

async function startRuntimeForward(
  onTestFinished: (cleanup: () => Promise<void>) => void,
  hooks: {
    beforeBind?: (id: string, port: number) => Promise<void>
    beforeProbe?: () => Promise<void>
  } = {}
) {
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
  vi.spyOn(connections, 'getConnection').mockReturnValue(connection)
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
        await hooks.beforeBind?.(id, localPort)
        const server = createServer()
        const runtime = new WebSocketServer({ noServer: true, clientTracking: false })
        server.on('upgrade', (request, socket, head) => {
          if (id === 'pf-1' && resetFirstForward) {
            socket.destroy()
            return
          }
          runtime.handleUpgrade(request, socket, head, (client) => {
            client.send('ready')
            client.close()
          })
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
      await hooks.beforeProbe?.()
      const port = environment.sshAccess?.localPort
      if (port === undefined) {
        return false
      }
      try {
        return (await readThroughForward(port, timeoutMs)) === 'ready'
      } catch {
        return false
      }
    }
  })
  onTestFinished(() => manager.shutdown())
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
  return {
    manager,
    environment,
    forwards,
    port,
    resetRequests: () => {
      resetFirstForward = true
    }
  }
}

it('replaces a forward that still listens but resets requests on the same SSH transport', async ({
  onTestFinished
}) => {
  const { manager, environment, forwards, port, resetRequests } =
    await startRuntimeForward(onTestFinished)

  await manager.recoverStaleForward(environment, () => environment)
  expect(forwards.listForwards().map((forward) => forward.id)).toEqual(['pf-1'])

  resetRequests()
  await expect(readThroughForward(port)).rejects.toThrow()
  await Promise.all([
    manager.recoverStaleForward(environment, () => environment),
    manager.recoverStaleForward(environment, () => environment)
  ])

  expect(forwards.listForwards().map((forward) => forward.localPort)).toEqual([port])
  await expect(readThroughForward(port)).resolves.toBe('ready')
})

it('restores traffic on the next background recovery when the replacement cannot bind', async ({
  onTestFinished
}) => {
  const portOccupier = createTcpServer()
  const { manager, environment, port, resetRequests } = await startRuntimeForward(onTestFinished, {
    beforeBind: async (id, port) => {
      if (id === 'pf-2') {
        portOccupier.listen(port, '127.0.0.1')
        await once(portOccupier, 'listening')
      }
    }
  })

  resetRequests()
  try {
    await expect(manager.recoverStaleForward(environment, () => environment)).rejects.toMatchObject(
      {
        code: 'EADDRINUSE'
      }
    )
  } finally {
    if (portOccupier.listening) {
      portOccupier.close()
      await once(portOccupier, 'close')
    }
  }

  await manager.recoverStaleForward(environment, () => environment)
  await expect(readThroughForward(port)).resolves.toBe('ready')
})

it('serves requests after ensure joins a recovery that loses its forward during the probe', async ({
  onTestFinished
}) => {
  const probeStarted = Promise.withResolvers<void>()
  const resumeProbe = Promise.withResolvers<void>()
  const { manager, environment, port } = await startRuntimeForward(onTestFinished, {
    beforeProbe: async () => {
      probeStarted.resolve()
      await resumeProbe.promise
    }
  })

  const recovery = manager.recoverStaleForward(environment, () => environment)
  await probeStarted.promise
  await manager.close(environment.id)
  const ensuring = manager.ensure(environment, () => environment)
  resumeProbe.resolve()
  await Promise.allSettled([recovery])
  await ensuring

  await expect(readThroughForward(port)).resolves.toBe('ready')
})
