import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import {
  adoptExistingLazyRelayClient,
  ensureLazyRelayClient,
  relayRuntimeDirFor,
  shutdownLazyRelayClient
} from './lazy-relay-daemon-host'

const describeUnix = process.platform === 'win32' ? describe.skip : describe

function parseClientMessage(line: string): { type?: string; id?: number } | null {
  const parsed: unknown = JSON.parse(line)
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const type = 'type' in parsed && typeof parsed.type === 'string' ? parsed.type : undefined
  const id = 'id' in parsed && typeof parsed.id === 'number' ? parsed.id : undefined
  return { type, id }
}

async function startFakeRelayServer(
  socketPath: string,
  tokenPath: string
): Promise<{ close: () => Promise<void> }> {
  await writeFile(tokenPath, 'test-relay-token', { mode: 0o600 })
  const startedAtMs = 1_700_000_000_000
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      let idx = buffer.indexOf('\n')
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (line) {
          const msg = parseClientMessage(line)
          if (msg?.type === 'hello') {
            socket.write(
              `${JSON.stringify({
                type: 'hello',
                ok: true,
                protocolVersion: PROTOCOL_VERSION,
                daemonIdentity: {
                  pid: process.pid,
                  startedAtMs,
                  launchNonce: 'relay-nonce',
                  providerRelay: true,
                  providerSpawn: true
                }
              })}\n`
            )
          } else if (msg?.id !== undefined) {
            socket.write(`${JSON.stringify({ id: msg.id, ok: true, result: {} })}\n`)
          }
        }
        idx = buffer.indexOf('\n')
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })
  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  }
}

describeUnix('lazy-relay-daemon-host', () => {
  const tempDirs: string[] = []
  const closers: (() => Promise<void>)[] = []

  afterEach(async () => {
    await shutdownLazyRelayClient({ killDaemon: true })
    await Promise.all(closers.splice(0).map((close) => close()))
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('creates <runtimeDir>/relay before launching and adopts an existing relay without spawning', async () => {
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-'))
    tempDirs.push(primaryDir)

    const client = await ensureLazyRelayClient(primaryDir, () => async (socketPath, tokenPath) => {
      // Directory must already exist when the launcher runs.
      const dirStat = await stat(relayRuntimeDirFor(primaryDir))
      expect(dirStat.isDirectory()).toBe(true)
      const srv = await startFakeRelayServer(socketPath, tokenPath)
      closers.push(srv.close)
      return { shutdown: srv.close }
    })

    expect(client?.getDaemonIdentity()?.providerRelay).toBe(true)
    expect(client?.getDaemonIdentity()?.providerSpawn).toBe(true)

    // Detach without killing the relay, then verify startup adoption reconnects cleanly.
    await shutdownLazyRelayClient({ killDaemon: false })
    const adopted = await adoptExistingLazyRelayClient(primaryDir)
    expect(adopted?.getDaemonIdentity()?.providerRelay).toBe(true)
  })

  it('aborts and shuts down a relay launch superseded by shutdownLazyRelayClient({ killDaemon: true })', async () => {
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-race-'))
    tempDirs.push(primaryDir)
    let markLauncherStarted!: () => void
    const launcherStarted = new Promise<void>((resolve) => {
      markLauncherStarted = resolve
    })
    let releaseLauncher!: () => void
    let shutdownCalled = false

    const inFlight = ensureLazyRelayClient(primaryDir, () => async (socketPath, tokenPath) => {
      markLauncherStarted()
      await new Promise<void>((resolve) => {
        releaseLauncher = resolve
      })
      const srv = await startFakeRelayServer(socketPath, tokenPath)
      closers.push(srv.close)
      return {
        shutdown: async () => {
          shutdownCalled = true
          await srv.close()
        }
      }
    })

    await launcherStarted
    await shutdownLazyRelayClient({ killDaemon: true })
    releaseLauncher()

    await expect(inFlight).resolves.toBeNull()
    expect(shutdownCalled).toBe(true)
  })
})
