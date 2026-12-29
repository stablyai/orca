import { createServer, type Server, type Socket } from 'node:net'
import type { ClientChannel } from 'ssh2'
import type { SshConnection } from '../connection/ssh-connection'
import type {
  ForwardSocketRoute,
  PortForwardStartOptions,
  SshPortForwardProvider,
  StartedPortForward
} from './ssh-port-forward-provider'

export class Ssh2PortForwardProvider implements SshPortForwardProvider {
  canHandle(conn: SshConnection): boolean {
    return conn.getClient() !== null
  }

  async start(conn: SshConnection, options: PortForwardStartOptions): Promise<StartedPortForward> {
    const client = conn.getClient()
    if (!client) {
      throw new Error('SSH connection is not established')
    }

    return startChannelPortForward(
      options,
      () =>
        new Promise<ClientChannel>((resolve, reject) => {
          client.forwardOut(
            options.localHost,
            options.localPort,
            options.remoteHost,
            options.remotePort,
            (err, channel) => (err ? reject(err) : resolve(channel))
          )
        }),
      (current) => current.getClient() === client
    )
  }
}

/** Keep the listener in Orca so the SSH client opens only the requested destination. */
export async function startChannelPortForward(
  options: PortForwardStartOptions,
  open: (
    signal: AbortSignal,
    retire: (detail: string) => void,
    peerPort: number | undefined
  ) => Promise<ClientChannel>,
  isCurrent: (conn: SshConnection) => boolean
): Promise<StartedPortForward> {
  const activeSockets = new Set<Socket>()
  let closed = false
  let retired = false
  let route: ForwardSocketRoute | undefined

  // Why noDelay: forwarded orcad RPC carries keystroke echo; Nagle would hold small writes behind an unacked segment.
  const server = createServer({ noDelay: true }, (socket) => {
    activeSockets.add(socket)
    const lifetime = new AbortController()
    socket.on('close', () => {
      lifetime.abort()
      activeSockets.delete(socket)
    })
    socket.on('error', () => socket.destroy())
    const attach = async (): Promise<void> => {
      if (route && (await route.accept(socket))) {
        return
      }
      if (closed || retired || socket.destroyed) {
        socket.destroy()
        return
      }
      const channel = await open(lifetime.signal, retire, socket.remotePort)
      if (closed || retired || socket.destroyed) {
        closeChannel(channel)
        socket.destroy()
        return
      }
      socket.pipe(channel).pipe(socket)
      channel.on('close', () => socket.destroy())
      channel.on('error', () => socket.destroy())
      socket.on('close', () => channel.close())
    }
    void attach().catch(() => socket.destroy())
  })

  await listenForPortForward(server, options.localHost, options.localPort)
  // Port 0 asks the OS to choose; callers must dial the actual bound port.
  const address = server.address()
  const localPort = typeof address === 'object' && address ? address.port : options.localPort

  const entry = {
    id: options.id,
    connectionId: options.connectionId,
    localPort,
    remoteHost: options.remoteHost,
    remotePort: options.remotePort,
    label: options.label
  }

  // Stop accepting after a lost login, while verified streams drain normally.
  function retire(detail: string): void {
    if (closed || retired) {
      return
    }
    retired = true
    server.close()
    options.onUnexpectedClose?.(entry, { kind: 'unexpected-exit', detail })
  }

  const close = (): Promise<void> => {
    if (closed) {
      return Promise.resolve()
    }
    closed = true
    route?.dispose()
    for (const socket of activeSockets) {
      socket.destroy()
    }
    if (retired) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      server.close(() => resolve())
    })
  }

  return {
    entry,
    close,
    installSocketRoute: (next) => {
      if (closed || retired || route) {
        next.dispose()
        throw new Error('SSH forward is no longer available')
      }
      route = next
    },
    dispose: () => {
      void close()
    },
    // Reconnect replaces client identity; this forward belongs to its original client.
    isLive: (current) => !closed && !retired && isCurrent(current)
  }
}

export function listenForPortForward(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.removeListener('listening', onListening)
      reject(
        new Error(`Failed to listen on ${host}:${port}: ${err.message}`, {
          cause: 'code' in err ? err.code : undefined
        })
      )
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      // An accept-time error (EMFILE) on a server with no listener would crash the main process.
      server.on('error', (error) => {
        console.warn(`[ssh] Port forward listener on ${host}:${port} failed: ${error.message}`)
      })
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}

function closeChannel(channel: ClientChannel): void {
  try {
    channel.close()
  } catch {
    /* best-effort cleanup for late ssh2 callbacks */
  }
}
