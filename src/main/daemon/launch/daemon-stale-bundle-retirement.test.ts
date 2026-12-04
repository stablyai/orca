import * as fs from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishDaemonEndpoint } from '../endpoint/publication/daemon-endpoint-ownership'
import { probeSocketConnect } from '../endpoint/publication/daemon-endpoint-probe'
import { prepareDaemonReplacement } from './daemon-replacement-preflight'
import { migrateLegacyDaemonScope } from '../process-scopes/daemon-cgroup-scope'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'

vi.mock(import('../process-scopes/daemon-cgroup-scope'), async (importOriginal) => ({
  ...(await importOriginal()),
  migrateLegacyDaemonScope: vi.fn()
}))

let dir: string

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'orca-stale-bundle-'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.mocked(migrateLegacyDaemonScope).mockReset()
  await fs.rm(dir, { recursive: true, force: true })
})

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
        await fs.link(retiredPath, socketPath)
      } finally {
        await new Promise<void>((resolve) => retired.close(() => resolve()))
      }

      const socketProbeStarted = Promise.withResolvers<'probing'>()
      const releaseSocketProbe = Promise.withResolvers<void>()
      const lstat = fs.lstat
      const socketProbe = vi.spyOn(fs, 'lstat').mockImplementation(async (path, options) => {
        if (path === socketPath) {
          socketProbeStarted.resolve('probing')
          await releaseSocketProbe.promise
        }
        return lstat(path, options)
      })
      const replacement = prepareDaemonReplacement({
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
      try {
        await expect(
          Promise.race([socketProbeStarted.promise, replacement.then(() => 'settled')])
        ).resolves.toBe('probing')
        await expect(
          Promise.race([
            replacement.then(() => 'settled'),
            new Promise((resolve) => setImmediate(() => resolve('main progressed')))
          ])
        ).resolves.toBe('main progressed')
      } finally {
        releaseSocketProbe.resolve()
        await expect(replacement).resolves.toBeNull()
        socketProbe.mockRestore()
      }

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

  it('migrates the authenticated legacy scope before preserving an incumbent', async () => {
    const adoptedIdentity = {
      pid: 9876,
      startedAtMs: 500,
      launchNonce: 'incumbent',
      appVersion: '0.0.1'
    }
    await fs.writeFile(getDaemonPidPath(dir), JSON.stringify(adoptedIdentity))
    let migratedPid: number | undefined
    vi.mocked(migrateLegacyDaemonScope).mockImplementation((pid) => {
      migratedPid = pid
      return true
    })
    const preserved = { shutdown: async () => {} }
    await expect(
      prepareDaemonReplacement({
        runtimeDir: dir,
        socketPath: getDaemonSocketPath(dir),
        tokenPath: getDaemonTokenPath(dir),
        entryPath: '/unused',
        recoveryDeadlineMs: Date.now() + 2_000,
        attributedReason: 'stale_bundle',
        adoptedIdentity,
        releaseAdoptionClient() {},
        preserveDaemon: async () => {
          expect(migratedPid).toBe(adoptedIdentity.pid)
          return preserved
        },
        launchNonce: 'successor'
      })
    ).resolves.toBe(preserved)
  })
})
