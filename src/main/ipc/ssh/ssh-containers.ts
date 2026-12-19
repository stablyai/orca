import { createServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { loadContainerTunnels, saveContainerTunnel } from './ssh-container-tunnel-store'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  decodePairingOffer,
  encodePairingOffer
} from '../../../shared/remote-runtime/pairing/pairing'
import type {
  SshContainerSummary,
  SshContainerRequest
} from '../../../shared/remote-runtime/ssh/ssh-container-types'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import type { SshConnectionStatus } from '../../../shared/remote-runtime/ssh/ssh-types'
import { execCommand, isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import {
  containerExec,
  parseSshContainerList,
  proxyContainerServer,
  startContainerServer
} from './ssh-container-commands'

function connected(manager: SshConnectionManager | null, targetId: string) {
  const conn = manager?.getConnection(targetId)
  if (!conn || conn.getTarget().owner || conn.getState().status !== 'connected') {
    throw new Error('Connect the SSH host first.')
  }
  return conn
}

export async function listSshContainers(
  manager: SshConnectionManager | null,
  targetId: string
): Promise<SshContainerSummary[]> {
  const conn = connected(manager, targetId)
  const results = await Promise.allSettled(
    (['docker', 'podman'] as const).map(async (runtime) => {
      const output = await execCommand(
        conn,
        `${
          runtime
        } ps --no-trunc --filter status=running --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}'`
      )
      return parseSshContainerList(output, runtime)
    })
  )
  if (results.every((result) => result.status === 'rejected')) {
    throw new Error('Cannot list containers. Check Docker or Podman access for this SSH user.')
  }
  return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
}

type Connection = ReturnType<typeof connected>
const tunnels = new Map<
  string,
  {
    targetId: string
    conn: Connection
    dropSockets: () => void
    close: () => void
    port: number
  }
>()

export function updateContainerTunnels(
  targetId: string,
  status: SshConnectionStatus,
  conn: Connection | null | undefined
): void {
  for (const tunnel of tunnels.values()) {
    if (tunnel.targetId !== targetId) {
      continue
    }
    if (
      tunnel.conn !== conn ||
      conn.isDisposed() ||
      status === 'disconnected' ||
      status === 'auth-failed' ||
      status === 'reconnection-failed'
    ) {
      tunnel.close()
    } else if (status !== 'connected') {
      // Keep the paired loopback address reserved while the same transport reconnects.
      tunnel.dropSockets()
    }
  }
}

export async function restoreContainerTunnels(conn: Connection, targetId: string): Promise<void> {
  if (conn.getTarget().owner || conn.isDisposed()) {
    return
  }
  const generation = conn.getConnectGeneration()
  const root = getAppEnvironment().getPath('userData')
  const saved = await loadContainerTunnels(root, targetId, await listEnvironments(root))
  for (const { request, port } of saved) {
    if (
      conn.isDisposed() ||
      generation !== conn.getConnectGeneration() ||
      conn.getState().status !== 'connected'
    ) {
      return
    }
    await openTunnel(conn, request, port).catch(() =>
      console.warn('Container tunnel restore failed. Reattach from the SSH host.')
    )
  }
}

async function openTunnel(
  conn: ReturnType<typeof connected>,
  request: SshContainerRequest,
  port = 0
) {
  const { targetId, runtime, id, user } = request
  const key = JSON.stringify([targetId, runtime, id, user])
  const existing = tunnels.get(key)
  if (existing?.conn === conn) {
    return existing.port
  }
  existing?.close()
  const generation = conn.getConnectGeneration()
  const command = containerExec({ ...request, path: '/' }, proxyContainerServer)
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    if (conn.isDisposed() || conn.getState().status !== 'connected') {
      socket.destroy()
      return
    }
    const openedAt = conn.getConnectGeneration()
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => sockets.delete(socket))
    void conn
      .exec(command)
      .then((channel) => {
        channel.on('error', () => socket.destroy())
        if (socket.destroyed || openedAt !== conn.getConnectGeneration()) {
          socket.destroy()
          channel.destroy()
          return
        }
        channel.stderr.resume()
        channel.once('close', () => socket.destroy())
        socket.once('close', () => channel.destroy())
        socket.pipe(channel).pipe(socket)
      })
      .catch(() => socket.destroy())
  })
  server.maxConnections = 64
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  const dropSockets = (): void => {
    for (const socket of sockets) {
      socket.destroy()
    }
  }
  const close = (): void => {
    server.close()
    dropSockets()
    if (tunnels.get(key)?.close === close) {
      tunnels.delete(key)
    }
  }
  server.on('error', close)
  if (
    !address ||
    typeof address === 'string' ||
    conn.isDisposed() ||
    generation !== conn.getConnectGeneration() ||
    conn.getState().status !== 'connected'
  ) {
    close()
    throw new Error('Container tunnel unavailable.')
  }
  const concurrent = tunnels.get(key)
  if (concurrent) {
    close()
    if (concurrent.conn !== conn) {
      throw new Error('SSH connection changed. Try again.')
    }
    return concurrent.port
  }
  server.unref()
  tunnels.set(key, { targetId, conn, close, dropSockets, port: address.port })
  return address.port
}

export async function attachContainer(
  manager: SshConnectionManager | null,
  request: SshContainerRequest
) {
  const conn = connected(manager, request.targetId)
  const generation = conn.getConnectGeneration()
  const command = containerExec(
    request,
    startContainerServer,
    request.id,
    request.install === true ? 'yes' : 'no',
    getAppEnvironment().getVersion()
  )
  const output = await execCommand(conn, command, { timeoutMs: 720_000 }).catch(
    (error: unknown) => {
      if (isSshCommandExitError(error)) {
        switch (error.exitCode) {
          case 41:
            throw new Error('Install Node.js or Python 3 in the container.')
          case 42:
            throw new Error('Orca Server missing. Enable installation and retry.')
          case 43:
            throw new Error('Only Linux x64 and arm64 are supported.')
          case 44:
            throw new Error(
              'Server installation failed. Check GitHub access, curl, tar and sha256sum.'
            )
        }
      }
      throw new Error('Cannot start Orca Server. Check container, user, directory and port 6768.')
    }
  )
  const code = output.match(/orca:\/\/pair\?code=[\w-]+/)?.[0]
  if (
    !code ||
    generation !== conn.getConnectGeneration() ||
    connected(manager, request.targetId) !== conn
  ) {
    throw new Error('Container pairing unavailable. Reconnect and retry.')
  }
  const offer = decodePairingOffer(code)
  const endpoint = new URL(offer.endpoint)
  if (
    offer.relay ||
    offer.scope === 'mobile' ||
    endpoint.protocol !== 'ws:' ||
    endpoint.hostname !== '127.0.0.1' ||
    endpoint.port !== '6768'
  ) {
    throw new Error('Unexpected container pairing address.')
  }
  endpoint.port = String(await openTunnel(conn, request))
  await saveContainerTunnel(
    getAppEnvironment().getPath('userData'),
    request,
    endpoint.href,
    offer.publicKeyB64
  )
  return {
    pairingCode: encodePairingOffer({ ...offer, endpoint: endpoint.href }),
    kind: output.trimStart().startsWith('git\n') ? 'git' : 'folder'
  }
}
