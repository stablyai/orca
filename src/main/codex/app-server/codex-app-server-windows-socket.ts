import { spawnProcess } from '@orca/process-host'
import { Duplex } from 'node:stream'
import type { CodexAppServerLaunch } from './codex-app-server-connection'

/** Node treats Windows pipe paths as named pipes. Codex can open its own AF_UNIX socket. */
export function openWindowsCodexSocket(path: string, launch: CodexAppServerLaunch): Duplex {
  const proxy = spawnProcess({
    program: launch.command,
    args: [...launch.args, 'app-server', 'proxy', '--sock', path],
    cwd: launch.cwd,
    stdio: 'pipe'
  })
  const socket = Duplex.from({ readable: proxy.stdout, writable: proxy.stdin })
  proxy.stderr.resume()
  proxy.on('error', (error) => socket.destroy(error))
  proxy.once('exit', (code) => {
    if (code !== 0 && !socket.destroyed) {
      socket.destroy(new Error(`Codex socket proxy exited with code ${code}`))
    }
  })
  socket.once('close', () => {
    if (proxy.exitCode === null && proxy.signalCode === null) {
      proxy.kill()
    }
  })
  return socket
}
