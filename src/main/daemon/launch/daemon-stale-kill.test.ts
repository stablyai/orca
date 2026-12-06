import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import type { SocketProbeOutcome } from '../endpoint/publication/daemon-endpoint-probe'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'

// A daemon creates its pid file before writing it, so an empty record may belong to a live daemon.
describe.skipIf(process.platform === 'win32')('killStaleDaemon over an empty pid record', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-stale-kill-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const pidPath = () => getDaemonPidPath(dir)
  const killWithProbe = (outcome: SocketProbeOutcome) =>
    killStaleDaemon(dir, getDaemonSocketPath(dir), getDaemonTokenPath(dir), undefined, {
      probeEndpoint: async () => outcome
    })

  it.each([
    ['', 'missing'],
    [' \n\t ', 'refused']
  ] as const)(
    'reclaims record %j once the endpoint is %s, so the next daemon can publish',
    async (record, outcome) => {
      writeFileSync(pidPath(), record, { mode: 0o600 })

      await expect(killWithProbe(outcome)).resolves.toEqual({
        killed: false,
        liveOwnerSurvived: false
      })
      expect(existsSync(pidPath())).toBe(false)

      publishDaemonPidFile(pidPath(), { pid: process.pid, startedAtMs: 1 })
      expect(parseDaemonPidFile(readFileSync(pidPath(), 'utf8'))?.pid).toBe(process.pid)
    }
  )

  it.each(['connected', 'unknown'] as const)(
    'keeps the record and declines replacement while the endpoint is %s',
    async (outcome) => {
      writeFileSync(pidPath(), '', { mode: 0o600 })

      await expect(killWithProbe(outcome)).resolves.toEqual({
        killed: false,
        liveOwnerSurvived: true
      })
      expect(existsSync(pidPath())).toBe(true)
    }
  )
})
