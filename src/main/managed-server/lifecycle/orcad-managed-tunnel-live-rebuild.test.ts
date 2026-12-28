// A control redial has nobody behind it: it may reopen a stranded tunnel, but never sign in to the
// host again or start a server someone stopped.
import { Client } from 'ssh2'
import { afterEach, expect, it, vi } from 'vitest'
import { createEnvironmentFromPairingOffer } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { SshConnection } from '../../ssh/connection/ssh-connection'
import { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { SshPortForwardManager } from '../../ssh/port-forwarding/ssh-port-forward'
import { SshConnectionStore } from '../../ssh/targets/ssh-connection-store'
import type { OrcadTunnelIdentity } from './orcad-managed-tunnel-identity'
import { OrcadManagedTunnelManager } from './orcad-managed-tunnel-manager'

const target: SshTarget = {
  id: 'box',
  label: 'box',
  host: 'box.invalid',
  port: 22,
  username: 'me',
  generation: 1,
  orcadFence: { environmentId: 'env' }
}
const environment = {
  ...createEnvironmentFromPairingOffer({
    id: 'env',
    name: 'box',
    now: 1,
    offer: { v: 2, endpoint: 'ws://127.0.0.1:41000', deviceToken: 't', publicKeyB64: 'k' }
  }),
  connectionDependency: 'ssh-tunnel' as const,
  orcadDeployment: {
    sshTargetId: 'box',
    sshTargetGeneration: 1,
    localPort: 41_000,
    remotePort: 6768
  }
}

function setup() {
  const connection = new SshConnection(target, { onStateChange: () => {} })
  const live = connection.getState()
  live.status = 'connected'
  vi.spyOn(connection, 'getState').mockReturnValue(live)
  const getClient = vi.spyOn(connection, 'getClient').mockReturnValue(new Client())
  const generation = vi.spyOn(connection, 'getConnectGeneration').mockReturnValue(1)
  const connections = new SshConnectionManager({ onStateChange: () => {} })
  vi.spyOn(connections, 'getConnection').mockReturnValue(connection)
  const signIn = vi.spyOn(connections, 'connect').mockResolvedValue(connection)
  const store: SshConnectionStore = Object.create(SshConnectionStore.prototype)
  vi.spyOn(store, 'getTarget').mockReturnValue(target)
  const opened: number[] = []
  const closed: number[] = []
  const openedIds: string[] = []
  const unexpectedCloseById = new Map<string, () => void>()
  const forwards = new SshPortForwardManager({}, [
    {
      canHandle: () => true,
      start: async (
        _,
        { id, connectionId, localPort, remoteHost, remotePort, onUnexpectedClose }
      ) => {
        opened.push(remotePort)
        openedIds.push(id)
        const entry = { id, connectionId, localPort, remoteHost, remotePort }
        unexpectedCloseById.set(id, () => onUnexpectedClose(entry, 'error'))
        return {
          entry,
          close: async () => {
            closed.push(remotePort)
          },
          dispose: () => {}
        }
      }
    }
  ])
  const startServer = vi.fn(async () => {})
  const ensureServing = vi.fn(async () => ({ state: 'serving' as const }))
  const verifyIdentity = vi.fn(async (): Promise<OrcadTunnelIdentity> => ({ verdict: 'verified' }))
  const resolveRemotePort = vi.fn(async () => 6768)
  const readPublishedPort = vi.fn<() => Promise<number | null>>(async () => 6768)
  const tunnels = new OrcadManagedTunnelManager({
    getConnectionManager: () => connections,
    getTargetStore: () => store,
    forwardManager: forwards,
    ensureServing,
    targeting: {
      resolveRemotePort,
      readPublishedPort,
      verifyIdentity,
      wakeStoppedServer: startServer
    }
  })
  return {
    rebuild: () => tunnels.rebuildOverLiveSsh(environment, async () => environment),
    ensure: () => tunnels.ensure(environment),
    forwards,
    opened,
    closed,
    openedIds,
    closeForwardUnexpectedly: (id: string) => unexpectedCloseById.get(id)?.(),
    signIn,
    startServer,
    ensureServing,
    live,
    getClient,
    generation,
    verifyIdentity,
    resolveRemotePort,
    readPublishedPort
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('reopens the tunnel an SSH reconnect stranded, over that connection alone', async () => {
  const { rebuild, opened, signIn, ensureServing, generation } = setup()
  await rebuild()
  await rebuild()
  expect(opened).toEqual([6768])
  generation.mockReturnValue(2)
  await rebuild()
  expect(opened).toEqual([6768, 6768])
  expect(signIn).not.toHaveBeenCalled()
  expect(ensureServing).not.toHaveBeenCalled()
})

it('leaves a dropped connection, and system SSH, which would sign in again, alone', async () => {
  const { rebuild, opened, signIn, live, getClient } = setup()
  live.status = 'reconnection-failed'
  await rebuild()
  live.status = 'connected'
  getClient.mockReturnValue(null)
  await rebuild()
  expect(opened).toEqual([])
  expect(signIn).not.toHaveBeenCalled()
})

it('does not start a stopped server whose port another process answers, unlike a request', async () => {
  const { rebuild, ensure, startServer, verifyIdentity } = setup()
  verifyIdentity.mockResolvedValue({ verdict: 'foreign', detail: 'another Orca' })
  await expect(rebuild()).rejects.toThrow('orcad_identity_mismatch')
  expect(startServer).not.toHaveBeenCalled()
  await expect(ensure()).rejects.toThrow('orcad_identity_mismatch')
  expect(startServer).toHaveBeenCalledTimes(1)
})

it('does not repeat a refused rebuild until SSH reconnects or a request builds', async () => {
  const { rebuild, ensure, opened, generation, verifyIdentity } = setup()
  verifyIdentity.mockResolvedValue({ verdict: 'unpaired', detail: 'device removed' })
  await expect(rebuild()).rejects.toThrow('orcad_pairing_rejected')
  await rebuild()
  expect(opened).toHaveLength(1)
  await expect(ensure()).rejects.toThrow('orcad_pairing_rejected')
  expect(opened).toHaveLength(2)
  generation.mockReturnValue(2)
  await expect(rebuild()).rejects.toThrow('orcad_pairing_rejected')
  expect(opened).toHaveLength(3)
})

it('does not wait on a build whose own identity check may be waiting on the redial', async () => {
  const { rebuild, ensure, opened, verifyIdentity } = setup()
  const identity = Promise.withResolvers<OrcadTunnelIdentity>()
  verifyIdentity.mockReturnValue(identity.promise)
  const requested = ensure()
  await rebuild()
  identity.resolve({ verdict: 'verified' })
  await requested
  expect(opened).toEqual([6768])
})

it('rebinds over the same live SSH connection when the server moves to a fallback port', async () => {
  const { rebuild, opened, closed, signIn, startServer, resolveRemotePort, readPublishedPort } =
    setup()
  await rebuild()
  expect(opened).toEqual([6768])
  expect(closed).toEqual([])

  // Server restarted on a fallback port (e.g. WSL2 mirrored mode where 6768 is held by Windows desktop).
  // Even if resolveRemotePort falls back to the stale persisted port, the discovered port wins.
  readPublishedPort.mockResolvedValue(6801)
  resolveRemotePort.mockResolvedValue(6768)
  await rebuild()
  expect(opened).toEqual([6768, 6801])
  expect(closed).toEqual([6768])

  // Subsequent redials while still on 6801 or when the published port is unreadable do not churn the tunnel.
  await rebuild()
  readPublishedPort.mockResolvedValue(null)
  await rebuild()
  expect(opened).toEqual([6768, 6801])
  expect(closed).toEqual([6768])
  expect(signIn).not.toHaveBeenCalled()
  expect(startServer).not.toHaveBeenCalled()
})

it('rebuilds when the matched tunnel closes while reading the published port', async () => {
  const { rebuild, closeForwardUnexpectedly, opened, openedIds, readPublishedPort } = setup()
  await rebuild()
  expect(opened).toEqual([6768])

  readPublishedPort.mockImplementationOnce(async () => {
    closeForwardUnexpectedly(openedIds[0])
    return 6768
  })
  await rebuild()

  expect(opened).toEqual([6768, 6768])
})
