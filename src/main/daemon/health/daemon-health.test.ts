import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DaemonServer } from '../server/daemon-server'
import { getDaemonSocketPath } from '../launch/daemon-spawner'
import { checkDaemonHealth } from './daemon-health'

describe.skipIf(process.platform === 'win32')('daemon health probe', () => {
  let dir: string
  let tokenPath: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'daemon-health-'))
    tokenPath = join(dir, 'test.token')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  // The daemon evicts a control socket whose clientId is reused (#60469).
  it('reports a live daemon healthy to overlapping probes', async () => {
    const socketPath = getDaemonSocketPath(dir)
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      spawnSubprocess: () => {
        throw new Error('health probes spawn no sessions')
      },
      ptySpawnHealthCheck: async () => {},
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    try {
      const verdicts = await Promise.all([
        checkDaemonHealth(socketPath, tokenPath),
        checkDaemonHealth(socketPath, tokenPath)
      ])
      expect(verdicts).toEqual(['healthy', 'healthy'])
    } finally {
      await server.shutdown()
    }
  })
})
