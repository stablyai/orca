import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import { inspectDaemonProcessIdentity } from '../endpoint/identity/daemon-pid-identity'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import type { SocketProbeOutcome } from '../endpoint/publication/daemon-endpoint-probe'
import {
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from '../endpoint/publication/daemon-socket-endpoint-path'
import { clearDaemonExitRecords } from './daemon-exit-record'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './daemon-protocol-cleanup'

vi.mock('../endpoint/identity/daemon-pid-identity', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  inspectDaemonProcessIdentity: vi.fn()
}))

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

const errno = (code: string): Error => Object.assign(new Error(code), { code })

// Windows libuv reports a missing or exited process as ESRCH and ERROR_ACCESS_DENIED as EPERM.
describe('killStaleDaemon signal errors', () => {
  const daemonPid = 4_242_424
  let dir = ''
  beforeEach(() => {
    dir = ''
    dir = mkdtempSync(join(tmpdir(), 'orca-stale-kill-'))
    publishDaemonPidFile(getDaemonPidPath(dir), { pid: daemonPid, startedAtMs: 1 })
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  })
  afterEach(() => {
    clearDaemonExitRecords()
    vi.useRealTimers()
    vi.restoreAllMocks()
    if (!dir) {
      return
    }
    const uid = process.getuid?.()
    if (process.platform !== 'win32' && uid !== undefined) {
      const socketPath = getDaemonSocketPath(dir)
      const relocatedDir = dirname(socketPath)
      if (
        socketPath.startsWith(`${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}/`) &&
        relocatedDir === shortDaemonSocketDir(dir, uid)
      ) {
        rmSync(socketPath, { force: true })
        try {
          rmdirSync(relocatedDir)
        } catch {
          // Ignore ENOENT/ENOTEMPTY when another socket or no relocated dir exists.
        }
      }
    }
    rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  it('preserves a replacement published during process inspection even when the PID is reused', async () => {
    const replacement = { pid: daemonPid, startedAtMs: 1, launchNonce: 'replacement' }
    const path = getDaemonPidPath(dir)
    vi.mocked(inspectDaemonProcessIdentity).mockImplementationOnce(async () => {
      writeFileSync(path, JSON.stringify(replacement))
      return 'match'
    })
    const signals: unknown[] = []
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      // Test files share a process, so another file's leftover check can land here.
      if (pid === daemonPid) {
        signals.push(signal)
      }
      throw errno('ESRCH')
    })
    const result = await killStaleDaemon(dir, getDaemonSocketPath(dir), getDaemonTokenPath(dir))
    expect(result).toEqual({ killed: false, liveOwnerSurvived: true })
    expect(signals).toEqual([])
    expect(parseDaemonPidFile(readFileSync(path, 'utf8'))).toMatchObject(replacement)
  })

  // A failed signal-0 check reads 'unknown' to the real inspector unless it is ESRCH.
  const run = async (
    signalError?: { at: 'SIGTERM-wait' | 'SIGKILL' | 'SIGKILL-wait'; error: Error },
    recheck: 'match' | 'unknown' = 'match'
  ) => {
    const inspect = vi.mocked(inspectDaemonProcessIdentity).mockResolvedValue('match')
    let sigkillSent = false
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      expect(pid).toBe(daemonPid)
      if (signal === 'SIGTERM') {
        inspect.mockResolvedValue(recheck)
      } else if (signal === 'SIGKILL') {
        if (signalError?.at === 'SIGKILL') {
          throw signalError.error
        }
        sigkillSent = true
      } else if (signal === 0) {
        const phase = sigkillSent ? 'SIGKILL-wait' : 'SIGTERM-wait'
        if (signalError?.at === phase) {
          throw signalError.error
        }
      }
      return true
    })
    let settled = false
    const outcome = killStaleDaemon(
      dir,
      getDaemonSocketPath(dir),
      getDaemonTokenPath(dir),
      undefined,
      {
        // A wedged daemon's endpoint times out, which proves nothing.
        probeEndpoint: async () => 'unknown'
      }
    ).finally(() => {
      settled = true
    })
    while (!settled) {
      await vi.advanceTimersByTimeAsync(100)
    }
    return {
      outcome: await outcome,
      recordKept: existsSync(getDaemonPidPath(dir)),
      signals: kill.mock.calls.map(([, signal]) => signal).filter((signal) => signal !== 0)
    }
  }

  it.each(['SIGTERM', 'SIGKILL'] as const)(
    'withholds %s when the PID is recycled during the final record read',
    async (signal) => {
      const read = incarnation.readDaemonPidRecordAsync
      const reread = vi.spyOn(incarnation, 'readDaemonPidRecordAsync')
      if (signal === 'SIGKILL') {
        reread.mockImplementationOnce(read)
      }
      reread.mockImplementationOnce(async (path) => {
        const record = await read(path)
        vi.mocked(inspectDaemonProcessIdentity).mockResolvedValue('mismatch')
        return record
      })
      const result = await run()
      expect(result.signals).toEqual(signal === 'SIGTERM' ? [] : ['SIGTERM'])
      expect(result.outcome).toEqual({ killed: false, liveOwnerSurvived: true })
      expect(result.recordKept).toBe(true)
    }
  )

  const unconfirmed = [errno('EPERM'), errno('EACCES'), new Error('unexpected')]

  it.each(unconfirmed)(
    'keeps the owner and its record when signal 0 fails with %s after SIGTERM',
    async (error) => {
      const result = await run({ at: 'SIGTERM-wait', error }, 'unknown')
      expect(result.outcome).toEqual({ killed: false, liveOwnerSurvived: true })
      expect(result.recordKept).toBe(true)
      expect(result.signals).toEqual(['SIGTERM'])
    }
  )
})
