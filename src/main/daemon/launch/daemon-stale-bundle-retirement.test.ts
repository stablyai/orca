import { link, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { publishDaemonEndpoint } from '../endpoint/publication/daemon-endpoint-ownership'
import { probeSocketConnect } from '../endpoint/publication/daemon-endpoint-probe'
import { prepareDaemonReplacement } from './daemon-replacement-preflight'
import { getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-stale-bundle-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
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
})
