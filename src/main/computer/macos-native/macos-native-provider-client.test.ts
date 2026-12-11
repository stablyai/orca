import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComputerProviderCapabilities } from '../../../shared/computer/computer-use-runtime-types'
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
  startSocket.mockReset()
  cleanups.splice(0).forEach((cleanup) => cleanup())
})

function makeCapabilities(
  overrides: { providerVersion?: string; launch?: boolean } = {}
): ComputerProviderCapabilities {
  return {
    platform: 'darwin',
    provider: 'macos-native',
    providerVersion: overrides.providerVersion ?? '1.0.0',
    protocolVersion: 1,
    supports: {
      apps: {
        list: true,
        bundleIds: true,
        pids: true,
        launch: overrides.launch ?? false
      },
      windows: {
        list: true,
        targetById: true,
        targetByIndex: true,
        focus: true,
        moveResize: true
      },
      observation: {
        screenshot: true,
        annotatedScreenshot: true,
        elementFrames: true,
        ocr: true
      },
      actions: {
        click: true,
        typeText: true,
        pressKey: true,
        hotkey: true,
        pasteText: true,
        scroll: true,
        drag: true,
        setValue: true,
        performAction: true
      },
      surfaces: {
        menus: true,
        dialogs: true,
        dock: true,
        menubar: true
      }
    }
  }
}

type ConnectedHelperServer = {
  started: StartedMacOSProviderSocket
  methods: string[]
  dropPeer: () => void
}

async function connectToHelperServer(
  capabilities: ComputerProviderCapabilities
): Promise<ConnectedHelperServer> {
  const socketDirectory = mkdtempSync(join(tmpdir(), 'orca-computer-use-test-'))
  const socketPath = join(socketDirectory, 'provider.sock')
  const methods: string[] = []
  let peerSocket: net.Socket | null = null
  const server = net.createServer((peer) => {
    peerSocket = peer
    let buffer = ''
    peer.setEncoding('utf8')
    peer.on('data', (chunk: string) => {
      buffer += chunk
      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex)
        buffer = buffer.slice(newlineIndex + 1)
        const request: { id: number; method: string } = JSON.parse(line)
        methods.push(request.method)
        const result = request.method === 'handshake' ? capabilities : { apps: [] }
        peer.write(`${JSON.stringify({ id: request.id, ok: true, result })}\n`)
        newlineIndex = buffer.indexOf('\n')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))
  const socket = net.connect({ path: socketPath })
  await new Promise<void>((resolve) => socket.once('connect', resolve))
  cleanups.push(() => {
    socket.destroy()
    server.close()
    rmSync(socketDirectory, { recursive: true, force: true })
  })
  return {
    started: { socket, socketDirectory, socketPath, socketToken: 'token' },
    methods,
    dropPeer: () => {
      peerSocket?.destroy()
    }
  }
}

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

  it('re-handshakes with a replacement helper after the active helper socket closes', async () => {
    const first = await connectToHelperServer(
      makeCapabilities({ providerVersion: '1.0.0', launch: false })
    )
    const second = await connectToHelperServer(
      makeCapabilities({ providerVersion: '2.0.0', launch: true })
    )
    startSocket.mockResolvedValueOnce(first.started).mockResolvedValueOnce(second.started)

    const client = new MacOSNativeProviderClient()
    await client.listApps()
    expect(first.methods).toEqual(['handshake', 'listApps'])

    const closed = new Promise<void>((resolve) => first.started.socket.once('close', resolve))
    first.dropPeer()
    await closed

    await client.listApps()
    expect(second.methods).toEqual(['handshake', 'listApps'])
    await expect(client.capabilities()).resolves.toMatchObject({
      providerVersion: '2.0.0',
      supports: { apps: { launch: true } }
    })
    client.shutdown()
  })

  it('re-handshakes after a transport error invalidates the active socket', async () => {
    const first = await connectToHelperServer(makeCapabilities({ providerVersion: '1.0.0' }))
    const second = await connectToHelperServer(makeCapabilities({ providerVersion: '2.0.0' }))
    startSocket.mockResolvedValueOnce(first.started).mockResolvedValueOnce(second.started)

    const client = new MacOSNativeProviderClient()
    await expect(client.capabilities()).resolves.toMatchObject({ providerVersion: '1.0.0' })
    expect(first.methods).toEqual(['handshake'])

    first.started.socket.emit('error', new Error('connection reset by peer'))

    await expect(client.capabilities()).resolves.toMatchObject({ providerVersion: '2.0.0' })
    expect(second.methods).toEqual(['handshake'])
    client.shutdown()
  })
})
