import '../pty-subprocess/testing/mock-descendant-sweep'
import { link, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DaemonRequestTimeoutError } from '../protocol/daemon-errors'
import { DaemonPtyAdapter } from '../providers/adapter/daemon-pty-adapter'
import { DaemonServer } from '../server/daemon-server'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import { publishDaemonEndpoint } from '../endpoint/publication/daemon-endpoint-ownership'
import { probeSocketConnect } from '../endpoint/publication/daemon-endpoint-probe'
import { prepareDaemonReplacement } from './daemon-replacement-preflight'
import { getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'

class StaleBundleAdapter extends DaemonPtyAdapter {
  checkForRetirement() {
    return this.replaceStaleBundleDaemonBeforeNewPty()
  }

  get connection() {
    return this.client
  }
}

let dir: string
let server: DaemonServer | undefined
const adapters: DaemonPtyAdapter[] = []

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-stale-bundle-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.allSettled(adapters.splice(0).map((adapter) => adapter.disconnectOnly()))
  await server?.shutdown()
  server = undefined
  await rm(dir, { recursive: true, force: true })
})

async function fixture() {
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = getDaemonTokenPath(dir)
  let exitProcess: ((code: number) => void) | undefined
  const finish = () => exitProcess?.(0)
  const subprocess: SubprocessHandle = {
    pid: 999_999_999,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill: finish,
    terminateOwnedTree: () => 'unavailable',
    forceKill: finish,
    signal() {},
    onData() {},
    onExit(callback) {
      exitProcess = callback
    },
    dispose() {}
  }
  server = new DaemonServer({
    socketPath,
    tokenPath,
    appVersion: '1.4.290',
    hostTerminalLedgerDir: join(dir, 'terminals'),
    spawnSubprocess: () => subprocess
  })
  await server.start()
  const owner = new DaemonPtyAdapter({ socketPath, tokenPath })
  const respawn = vi.fn(async () => {})
  const adopter = new StaleBundleAdapter({
    socketPath,
    tokenPath,
    runtimeDir: dir,
    packagedAppVersion: '1.4.291',
    respawn
  })
  adapters.push(adopter, owner)
  await adopter.connection.ensureConnected()
  return { adopter, owner, respawn, finish }
}

describe('stale terminal host retirement', () => {
  it.skipIf(process.platform === 'win32')(
    'allows the next publisher to claim a refused socket left by the departed host',
    async () => {
      const socketPath = getDaemonSocketPath(dir)
      const tokenPath = getDaemonTokenPath(dir)
      const retired = createServer()
      const retiredPath = join(dir, 'retired.sock')
      await new Promise<void>((resolve, reject) => {
        retired.once('error', reject)
        retired.listen(retiredPath, resolve)
      })
      try {
        await link(retiredPath, socketPath)
      } finally {
        await new Promise<void>((resolve) => retired.close(() => resolve()))
      }

      await expect(
        prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/unused',
          recoveryDeadlineMs: Date.now() + 2_000,
          attributedReason: 'stale_bundle',
          releaseAdoptionClient() {},
          preserveDaemon: async () => {
            throw new Error('the old daemon exited')
          },
          launchNonce: 'successor'
        })
      ).resolves.toBeNull()

      const successor = createServer()
      const successorPath = join(dir, 'successor.sock')
      try {
        await new Promise<void>((resolve, reject) => {
          successor.once('error', reject)
          successor.listen(successorPath, resolve)
        })
        await expect(
          publishDaemonEndpoint(successorPath, socketPath, probeSocketConnect)
        ).resolves.toMatchObject({ status: 'published' })
        await expect(probeSocketConnect(socketPath)).resolves.toBe('connected')
      } finally {
        await new Promise<void>((resolve) => successor.close(() => resolve()))
      }
    }
  )

  it('keeps a restored terminal attached when the daemon refuses retirement but its reply is lost', async () => {
    const { adopter, owner, respawn } = await fixture()
    const original = adopter.connection.request.bind(adopter.connection)
    vi.spyOn(adopter.connection, 'request').mockImplementation(
      async (type, payload, timeout, signal) => {
        if (type === 'shutdownIfIdle') {
          await owner.spawn({ sessionId: 'kept', cwd: dir, cols: 80, rows: 24 })
          await adopter.attach('kept')
          await original(type, payload, timeout, signal)
          throw new DaemonRequestTimeoutError('Lost idle reply')
        }
        return original(type, payload, timeout, signal)
      }
    )

    await adopter.checkForRetirement()
    expect(respawn).not.toHaveBeenCalled()
    expect(adopter.hasPty('kept')).toBe(true)
    await expect(adopter.connection.request('getSize', { sessionId: 'kept' })).resolves.toEqual({
      size: { cols: 80, rows: 24 }
    })
  })

  it('reuses a busy host inventory across fresh spawn attempts and rechecks a missed exit on demand', async () => {
    const { adopter, owner, respawn, finish } = await fixture()
    await owner.spawn({ sessionId: 'hidden', cwd: dir, cols: 80, rows: 24 })
    await owner.disconnectOnly()
    const requests = vi.spyOn(adopter.connection, 'request')

    for (let attempt = 0; attempt < 4; attempt++) {
      await adopter.checkForRetirement()
    }
    expect(requests.mock.calls.map(([type]) => type)).toEqual([
      'listSessions',
      'getSize',
      'getSize',
      'getSize'
    ])

    finish()
    await adopter.checkForRetirement()
    expect(requests.mock.calls.map(([type]) => type)).toEqual([
      'listSessions',
      'getSize',
      'getSize',
      'getSize',
      'getSize',
      'listSessions',
      'shutdownIfIdle'
    ])
    expect(respawn).toHaveBeenCalledOnce()
  })
})
