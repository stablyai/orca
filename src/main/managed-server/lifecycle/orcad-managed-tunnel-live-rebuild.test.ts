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
  const unexpectedCloses: (() => void)[] = []
  const forwards = new SshPortForwardManager({}, [
    {
      canHandle: () => true,
      start: async (_, spec) => {
        const { id, connectionId, localPort, remoteHost, remotePort, onUnexpectedClose } = spec
        const entry = { id, connectionId, localPort, remoteHost, remotePort }
        opened.push(remotePort)
        unexpectedCloses.push(() => onUnexpectedClose?.(entry, { kind: 'unexpected-exit' }))
        return {
          entry,
          close: async () => {},
          dispose: () => {}
        }
      }
    }
  ])
  const startServer = vi.fn(async () => {})
  const ensureServing = vi.fn(async () => ({ state: 'serving' as const }))
  const verifyIdentity = vi.fn(async (): Promise<OrcadTunnelIdentity> => ({ verdict: 'verified' }))
  const resolveRemotePort = vi.fn(async () => 6768)
  const readPublishedPort = vi.fn<() => Promise<number | null>>(async () => null)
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
    opened,
    signIn,
    startServer,
    ensureServing,
    live,
    getClient,
    generation,
    verifyIdentity,
    readPublishedPort,
    closeForwards: () => unexpectedCloses.splice(0).forEach((close) => close())
  }
}

afterEach(() => {
  vi.useRealTimers()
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

it('follows the server to the port it moved to over the same live SSH connection', async () => {
  const { rebuild, opened, signIn, startServer, readPublishedPort } = setup()
  await rebuild()
  readPublishedPort.mockResolvedValue(6801)
  await rebuild()
  await rebuild()
  readPublishedPort.mockResolvedValue(null)
  await rebuild()
  expect(opened).toEqual([6768, 6801])
  expect(signIn).not.toHaveBeenCalled()
  expect(startServer).not.toHaveBeenCalled()
})

it('reads the port for the first dial only when nothing answered as the paired server yet', async () => {
  const proven = setup()
  await proven.ensure()
  await proven.rebuild()
  expect(proven.readPublishedPort).not.toHaveBeenCalled()
  proven.readPublishedPort.mockResolvedValue(6801)
  await proven.rebuild()
  expect(proven.opened).toEqual([6768, 6801])

  const silent = setup()
  silent.verifyIdentity.mockResolvedValue({ verdict: 'unreachable', detail: 'no answer' })
  await silent.ensure()
  silent.readPublishedPort.mockResolvedValue(6801)
  await silent.rebuild()
  expect(silent.opened).toEqual([6768, 6801])
})

it('reopens a tunnel that closed while the published port was being read', async () => {
  const { rebuild, opened, closeForwards, readPublishedPort } = setup()
  await rebuild()
  readPublishedPort.mockImplementationOnce(async () => {
    closeForwards()
    return 6768
  })
  await rebuild()
  expect(opened).toEqual([6768, 6768])
})

it('looks again once the port is readable after another Orca answered on the guessed one (#88425)', async () => {
  const { rebuild, opened, verifyIdentity, readPublishedPort } = setup()
  verifyIdentity.mockResolvedValueOnce({ verdict: 'foreign', detail: 'another Orca' })
  await expect(rebuild()).rejects.toThrow('orcad_identity_mismatch')
  await rebuild()
  expect(opened).toEqual([6768])
  readPublishedPort.mockResolvedValue(6801)
  await rebuild()
  expect(opened).toEqual([6768, 6801])
})

it('keeps the tunnel when the port read never answers, for the redial and a request that joined it', async () => {
  const { rebuild, ensure, opened, readPublishedPort } = setup()
  await rebuild()
  vi.useFakeTimers()
  readPublishedPort.mockReturnValue(Promise.withResolvers<number | null>().promise)
  const redial = rebuild()
  const request = ensure()
  await vi.advanceTimersByTimeAsync(5_000)
  await Promise.all([redial, request])
  expect(readPublishedPort).toHaveBeenCalledTimes(1)
  expect(opened).toEqual([6768])
})
