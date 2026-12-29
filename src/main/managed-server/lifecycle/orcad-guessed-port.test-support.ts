import { connect, createServer, type Server } from 'node:net'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'

async function listenOnFreePort(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('No TCP port')
  }
  return address.port
}

export async function reserveFreePort(): Promise<number> {
  const server = createServer()
  const port = await listenOnFreePort(server)
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** A port that drops every connection until `otherAnswers`, then belongs to another server. */
export async function openGuessedPort(otherPort: number) {
  const server = createServer((socket) => {
    socket.on('error', () => {})
    if (!guessed.otherAnswers) {
      socket.destroy()
      return
    }
    guessed.reachedOther += 1
    const onward = connect(otherPort, '127.0.0.1')
    onward.on('error', () => {}).on('close', () => socket.destroy())
    socket.on('close', () => onward.destroy())
    socket.pipe(onward).pipe(socket)
  })
  const guessed = { server, port: 0, otherAnswers: false, reachedOther: 0 }
  guessed.port = await listenOnFreePort(server)
  return guessed
}

/** An SSH connection whose host is this machine: each forwarded channel is a loopback socket. */
export function createLoopbackSshConnection() {
  return {
    isDisposed: () => false,
    getConnectGeneration: () => 1,
    getState: () => ({ status: 'connected' }),
    usesSystemSshTransport: () => false,
    sharedLoginSocketPath: () => null,
    getClient: () => ({
      forwardOut: (
        _from: string,
        _fromPort: number,
        _to: string,
        port: number,
        opened: (error: Error | undefined, channel?: object) => void
      ) => {
        const socket = connect(port, '127.0.0.1')
        const channel = Object.assign(socket, { close: () => void socket.destroy() })
        socket.once('connect', () => opened(undefined, channel)).once('error', opened)
      }
    })
  }
}

/** The host's answer to the port-file read: the proven pid, then the file. */
export function runtimeMetadataAnswer(port: number): string {
  const metadata = {
    pid: 4242,
    runtimeId: 'r',
    transports: [{ kind: 'websocket', endpoint: `ws://127.0.0.1:${port}` }],
    authToken: 'x',
    startedAt: 1
  }
  return `4242\n${JSON.stringify(metadata)}`
}

export function linuxRemoteContext(target: object, connection: object) {
  return {
    activationRecord: { active: '0.1.0+aa01' },
    connection,
    host: { os: 'linux', arch: 'x64', pathFlavor: 'posix', commandDialect: 'posix' },
    remoteHome: '/home/u',
    userDataDir: '/home/u/.orca',
    target
  }
}

export function installProfileAppEnvironment(profile: string): void {
  setAppEnvironment({
    getPath: () => profile,
    getAppPath: () => profile,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
}
