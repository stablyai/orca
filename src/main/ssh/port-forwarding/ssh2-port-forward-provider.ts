import { createServer, isIPv6, type Server, type Socket } from 'node:net'
import type { ClientChannel } from 'ssh2'
import type { SshConnection } from '../connection/ssh-connection'
import type {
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

    const dialHost = toSshDestinationHost(options.remoteHost)
    const activeSockets = new Set<Socket>()
    let closed = false

    // Why noDelay: forwarded orcad RPC carries keystroke echo; Nagle would hold small writes behind an unacked segment.
    // Half-open keeps a response flowing after a client shuts down its request side.
    const server = createServer({ noDelay: true, allowHalfOpen: true }, (socket) => {
      activeSockets.add(socket)
      socket.on('close', () => activeSockets.delete(socket))
      socket.on('error', () => socket.destroy())

      // Dropped SSH transports can throw synchronously; contain failure before it kills main.
      try {
        client.forwardOut(
          options.localHost,
          options.localPort,
          dialHost,
          options.remotePort,
          (err, channel) => {
            if (err) {
              socket.destroy()
              return
            }
            if (closed || socket.destroyed) {
              closeChannel(channel)
              socket.destroy()
              return
            }
            socket.pipe(channel).pipe(socket)
            // destroySoon lets pending response bytes flush before the socket is torn down.
            channel.on('close', () => socket.destroySoon())
            channel.on('error', () => socket.destroy())
            socket.on('close', () => channel.close())
          }
        )
      } catch {
        socket.destroy()
      }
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

    const close = (): Promise<void> => {
      if (closed) {
        return Promise.resolve()
      }
      closed = true
      for (const socket of activeSockets) {
        socket.destroy()
      }
      return new Promise((resolve) => {
        server.close(() => resolve())
      })
    }

    return {
      entry,
      close,
      dispose: () => {
        void close()
      },
      // Reconnect replaces client identity; this forward belongs to its original client.
      isLive: (current) => !closed && current.getClient() === client,
      listeningOnStart: true
    }
  }
}

export function listenForPortForward(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.removeListener('listening', onListening)
      reject(new Error(`Failed to listen on ${host}:${port}: ${err.message}`))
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

// ssh2 writes the direct-tcpip destination verbatim; sshd's getaddrinfo rejects URL-style "[::1]".
function toSshDestinationHost(host: string): string {
  if (host.startsWith('[') && host.endsWith(']')) {
    const inner = host.slice(1, -1)
    if (isIPv6(inner)) {
      return inner
    }
  }
  return host
}

function closeChannel(channel: ClientChannel): void {
  try {
    channel.close()
  } catch {
    /* best-effort cleanup for late ssh2 callbacks */
  }
}
