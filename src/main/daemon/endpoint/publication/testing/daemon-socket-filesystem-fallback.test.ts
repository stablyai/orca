import { existsSync, lstatSync, mkdtempSync, readlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonClient } from '../../../transport/client/daemon-client'
import { DaemonServer } from '../../../server/daemon-server'
import { getDaemonSocketPath } from '../../../launch/daemon-spawner'
import { probeSocketConnect } from '../daemon-endpoint-probe'
import { shortDaemonSocketDir } from '../daemon-socket-endpoint-path'
import { refuseUnixSocketsIn } from './unix-socket-filesystem.test-fixture'

describe.skipIf(process.platform === 'win32')('daemon socket on an unsupported filesystem', () => {
  let directory = ''
  const servers: DaemonServer[] = []
  const clients: DaemonClient[] = []

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      client.disconnect()
    }
    await Promise.all(servers.splice(0).map((server) => server.shutdown()))
    vi.restoreAllMocks()
    if (directory) {
      rmSync(shortDaemonSocketDir(directory, process.getuid!()), { recursive: true, force: true })
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps the canonical endpoint reachable through ownership checks and a stopped-owner replacement', async () => {
    directory = mkdtempSync(join(tmpdir(), 'fs-daemon-'))
    const socketPath = getDaemonSocketPath(directory)
    const tokenPath = join(directory, 'daemon.token')
    expect(dirname(socketPath)).toBe(directory)
    refuseUnixSocketsIn(directory)
    const createDaemon = (): DaemonServer => {
      const server = new DaemonServer({
        socketPath,
        tokenPath,
        hostTerminalLedgerDir: join(directory, 'terminals'),
        spawnSubprocess: () => {
          throw new Error('This endpoint regression does not create PTYs')
        }
      })
      servers.push(server)
      return server
    }
    const connect = async (): Promise<DaemonClient> => {
      const client = new DaemonClient({ socketPath, tokenPath })
      clients.push(client)
      await client.ensureConnected()
      return client
    }

    const incumbent = createDaemon()
    await incumbent.start()
    const fallback = readlinkSync(socketPath)
    expect(fallback).toMatch(/^\/tmp\/\.orca-daemon-\d+\/[0-9a-f]{12}\/\.p[0-9a-f]{10}$/)
    expect(lstatSync(dirname(fallback)).mode & 0o777).toBe(0o700)
    expect(lstatSync(fallback).mode & 0o777).toBe(0o600)
    const client = await connect()
    await expect(client.request('listSessions', {})).resolves.toMatchObject({ sessions: [] })
    await expect(probeSocketConnect(socketPath)).resolves.toBe('connected')

    await expect(createDaemon().start()).rejects.toMatchObject({ reason: 'occupied' })
    expect(readlinkSync(socketPath)).toBe(fallback)
    await expect(client.request('listSessions', {})).resolves.toMatchObject({ sessions: [] })

    client.disconnect()
    await incumbent.shutdown()
    expect(lstatSync(socketPath).isSymbolicLink()).toBe(true)
    expect(existsSync(fallback)).toBe(false)
    await expect(probeSocketConnect(socketPath)).resolves.toBe('refused')

    await createDaemon().start()
    expect(readlinkSync(socketPath)).not.toBe(fallback)
    await expect((await connect()).request('listSessions', {})).resolves.toMatchObject({
      sessions: []
    })
  })
})
