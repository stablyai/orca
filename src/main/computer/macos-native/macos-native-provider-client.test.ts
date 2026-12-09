import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MacOSNativeProviderClient } from './macos-native-provider-client'
import type * as MacOSNativeProviderTransport from './macos-native-provider-transport'
import type { StartedMacOSProviderSocket } from './macos-native-provider-transport'

const startSocket = vi.hoisted(() => vi.fn<() => Promise<StartedMacOSProviderSocket>>())

vi.mock('./macos-native-provider-paths', () => ({
  resolveMacOSComputerUseExecutablePath: () => '/fake/orca-computer-use-macos'
}))

vi.mock('./macos-native-provider-transport', async (importActual) => ({
  ...(await importActual<typeof MacOSNativeProviderTransport>()),
  startMacOSNativeProviderSocket: startSocket
}))

const cleanups: (() => void)[] = []

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
})

// A connected client socket whose peer has already closed, so the next write fails with EPIPE.
async function connectToClosedPeer(): Promise<StartedMacOSProviderSocket> {
  const socketDirectory = mkdtempSync(join(tmpdir(), 'orca-computer-use-test-'))
  const socketPath = join(socketDirectory, 'provider.sock')
  const peerClosed = new Promise<void>((resolve) => {
    const server = net.createServer((peer) => {
      peer.on('close', () => resolve())
      peer.destroy()
    })
    server.listen(socketPath)
    cleanups.push(() => server.close())
  })
  // Paused so the client does not read the peer's FIN before the request write.
  const socket = net.connect({ path: socketPath, allowHalfOpen: true })
  socket.pause()
  await new Promise<void>((resolve) => socket.once('connect', resolve))
  await peerClosed
  cleanups.push(() => {
    socket.destroy()
    rmSync(socketDirectory, { recursive: true, force: true })
  })
  return { socket, socketDirectory, socketPath, socketToken: 'token' }
}

// Unix domain socket paths are POSIX-only; the client itself is macOS-only.
describe.skipIf(process.platform === 'win32')('MacOSNativeProviderClient', () => {
  it('rejects a request whose write hits a closed helper socket without an unhandled rejection', async () => {
    startSocket.mockImplementation(connectToClosedPeer)
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const client = new MacOSNativeProviderClient()
      await expect(client.listApps()).rejects.toMatchObject({ code: 'accessibility_error' })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])
      client.shutdown()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
