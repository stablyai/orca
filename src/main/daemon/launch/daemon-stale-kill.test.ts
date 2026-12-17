import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import { inspectDaemonProcessIdentity } from '../endpoint/identity/daemon-pid-identity'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import type { SocketProbeOutcome } from '../endpoint/publication/daemon-endpoint-probe'
import {
  ensureDaemonSocketDir,
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from '../endpoint/publication/daemon-socket-endpoint-path'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { DaemonClient } from '../transport/client/daemon-client'
import { DaemonHelloTimeoutError } from '../transport/client/daemon-client-hello-handshake'
import { settleNonIdleShutdownExit, verifyUnackedShutdownExit } from './daemon-cleanup-probes'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from './daemon-exit-record'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'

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

  it.each([
    ['{"pid":0}', 'missing'],
    ['{"pid":1.5}', 'refused'],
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
    vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      signals.push(signal)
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

  it('treats ESRCH on initial SIGTERM as confirmed absence without reporting a stop kill', async () => {
    vi.mocked(inspectDaemonProcessIdentity).mockResolvedValue('match')
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      expect(pid).toBe(daemonPid)
      expect(signal).toBe('SIGTERM')
      throw errno('ESRCH')
    })
    const outcome = await killStaleDaemon(
      dir,
      getDaemonSocketPath(dir),
      getDaemonTokenPath(dir),
      undefined,
      { probeEndpoint: async () => 'unknown' }
    )
    expect(outcome).toEqual({ killed: false, liveOwnerSurvived: false })
    expect(existsSync(getDaemonPidPath(dir))).toBe(false)
  })

  it('does not claim a kill when SIGTERM succeeds on a zombie child that already exited with code 139', async () => {
    vi.mocked(inspectDaemonProcessIdentity).mockResolvedValue('match')
    const zombie = new EventEmitter()
    watchLaunchedDaemonExit(zombie, { pid: daemonPid, launchNonce: '', startedAtMs: 1 })
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      expect(pid).toBe(daemonPid)
      if (signal === 'SIGTERM') {
        // POSIX zombie: SIGTERM succeeds without ESRCH, then libuv reaps exit [139, null].
        queueMicrotask(() => zombie.emit('exit', 139, null))
        return true
      }
      throw errno('ESRCH')
    })
    const outcome = await killStaleDaemon(
      dir,
      getDaemonSocketPath(dir),
      getDaemonTokenPath(dir),
      undefined,
      { probeEndpoint: async () => 'unknown' }
    )
    expect(outcome).toEqual({ killed: false, liveOwnerSurvived: false })
    expect(existsSync(getDaemonPidPath(dir))).toBe(false)
    expect(takeLastDaemonExit(undefined, { pid: daemonPid, startedAtMs: 1 })?.code).toBe(139)
  })

  it.each(['SIGTERM-wait', 'SIGKILL', 'SIGKILL-wait'] as const)(
    'treats ESRCH at %s as a confirmed exit',
    async (at) => {
      const result = await run({ at, error: errno('ESRCH') }, 'match')
      expect(result.outcome).toEqual({ killed: true, liveOwnerSurvived: false })
      expect(result.recordKept).toBe(false)
    }
  )

  it.each(unconfirmed)(
    'keeps the owner and its record when signal 0 fails with %s after SIGTERM',
    async (error) => {
      const result = await run({ at: 'SIGTERM-wait', error }, 'unknown')
      expect(result.outcome).toEqual({ killed: false, liveOwnerSurvived: true })
      expect(result.recordKept).toBe(true)
      expect(result.signals).toEqual(['SIGTERM'])
    }
  )

  it.each(unconfirmed)(
    'keeps the owner and its record when SIGKILL fails with %s',
    async (error) => {
      const result = await run({ at: 'SIGKILL', error }, 'match')
      expect(result.outcome).toEqual({ killed: false, liveOwnerSurvived: true })
      expect(result.recordKept).toBe(true)
    }
  )

  it.each(unconfirmed)(
    'keeps the owner and its record when signal 0 fails with %s after SIGKILL',
    async (error) => {
      const result = await run({ at: 'SIGKILL-wait', error }, 'match')
      expect(result.outcome).toEqual({ killed: false, liveOwnerSurvived: true })
      expect(result.recordKept).toBe(true)
    }
  )

  it('separates non-idle shutdown acknowledgment from endpoint absence and notifies retirement/teardown before throwing on takeover', async () => {
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = getDaemonTokenPath(dir)
    const pidPath = getDaemonPidPath(dir)
    ensureDaemonSocketDir(socketPath)
    const ownerA = { pid: daemonPid, startedAtMs: 1, launchNonce: 'owned-A' }
    writeFileSync(tokenPath, 'test-token', { mode: 0o600 })

    // 1) Non-idle shutdown RPC: reconcile watched clean code-0 exit on lost reply, preserve code-139 crash,
    //    and fire onTargetStopped on every confirmed stop.
    const runShutdownScenario = async (
      mode: 'unacked-unknown' | 'unacked-crash-139' | 'unacked-clean-0' | 'acked'
    ): Promise<{ accepted: number; stopped: number }> => {
      let accepted = 0
      let stopped = 0
      let processAlive = true
      rmSync(socketPath, { force: true })
      rmSync(pidPath, { force: true })
      clearDaemonExitRecords()
      const child = new EventEmitter()
      if (mode === 'unacked-crash-139' || mode === 'unacked-clean-0') {
        watchLaunchedDaemonExit(child, ownerA)
      }
      publishDaemonPidFile(pidPath, ownerA)
      const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (pid === daemonPid && signal === 0) {
          if (processAlive) {
            return true
          }
          throw errno('ESRCH')
        }
        return true
      })
      const server = createServer((sock) => {
        let buf = ''
        sock.on('data', (chunk) => {
          buf += chunk.toString('utf8')
          for (;;) {
            const nl = buf.indexOf('\n')
            if (nl === -1) {
              break
            }
            const line = buf.slice(0, nl)
            buf = buf.slice(nl + 1)
            const msg = JSON.parse(line)
            if (msg.type === 'hello') {
              sock.write(`${JSON.stringify({ ok: true, daemonIdentity: ownerA })}\n`)
            } else if (msg.type === 'listSessions') {
              sock.write(`${JSON.stringify({ id: msg.id, ok: true, payload: { sessions: [] } })}\n`)
            } else if (msg.type === 'shutdown') {
              if (mode === 'acked') {
                sock.write(`${JSON.stringify({ id: msg.id, ok: true, payload: {} })}\n`)
              } else {
                sock.destroy()
              }
              processAlive = false
              if (mode === 'unacked-crash-139') {
                child.emit('exit', 139, null)
              } else if (mode === 'unacked-clean-0') {
                child.emit('exit', 0, null)
              }
              server.close()
              rmSync(socketPath, { force: true })
              rmSync(pidPath, { force: true })
            }
          }
        })
      })
      await new Promise<void>((resolve) => server.listen(socketPath, resolve))
      try {
        const res = await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, ownerA, {
          onShutdownAccepted: () => {
            accepted++
          },
          onTargetStopped: () => {
            stopped++
          }
        })
        expect(res).toEqual({ cleaned: true, killedCount: 0, killedRelayCount: 0 })
        return { accepted, stopped }
      } finally {
        killSpy.mockRestore()
        server.close()
        rmSync(socketPath, { force: true })
      }
    }

    expect(await runShutdownScenario('unacked-unknown')).toEqual({ accepted: 0, stopped: 1 })
    expect(await runShutdownScenario('unacked-crash-139')).toEqual({ accepted: 0, stopped: 1 })
    expect(takeLastDaemonExit(undefined, ownerA)?.code).toBe(139)
    expect(await runShutdownScenario('unacked-clean-0')).toEqual({ accepted: 1, stopped: 1 })
    expect(takeLastDaemonExit(undefined, ownerA)).toBeNull()
    expect(await runShutdownScenario('acked')).toEqual({ accepted: 1, stopped: 1 })

    // 1b) M1: Failed shutdown write with A STILL ALIVE & connected, while B's live PID record is in pidPath:
    //     must reject with DaemonEndpointOwnershipError WITHOUT invoking onTargetStopped or onShutdownAccepted.
    rmSync(socketPath, { force: true })
    rmSync(pidPath, { force: true })
    clearDaemonExitRecords()
    const liveOwnerB = { pid: daemonPid + 2, startedAtMs: 3, launchNonce: 'live-B' }
    publishDaemonPidFile(pidPath, ownerA)
    const liveServerA = createServer((sock) => {
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        for (;;) {
          const nl = buf.indexOf('\n')
          if (nl === -1) {
            break
          }
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          const msg = JSON.parse(line)
          if (msg.type === 'hello') {
            sock.write(`${JSON.stringify({ ok: true, daemonIdentity: ownerA })}\n`)
          } else if (msg.type === 'listSessions') {
            sock.write(`${JSON.stringify({ id: msg.id, ok: true, payload: { sessions: [] } })}\n`)
          } else if (msg.type === 'shutdown') {
            rmSync(pidPath, { force: true })
            publishDaemonPidFile(pidPath, liveOwnerB)
            sock.destroy()
          }
        }
      })
    })
    await new Promise<void>((resolve) => liveServerA.listen(socketPath, resolve))
    const m1KillSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    let m1Accepted = 0
    let m1Stopped = 0
    try {
      const m1Promise = cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, ownerA, {
        onShutdownAccepted: () => {
          m1Accepted++
        },
        onTargetStopped: () => {
          m1Stopped++
        }
      })
      const m1Rejection = expect(m1Promise).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(2_000)
      await m1Rejection
      expect(m1Accepted).toBe(0)
      expect(m1Stopped).toBe(0)
    } finally {
      m1KillSpy.mockRestore()
      await new Promise<void>((resolve) => liveServerA.close(() => resolve()))
      rmSync(socketPath, { force: true })
    }

    // 1c) M2: A accepts one socket probe after shutdown disconnect, then exits 139 before liveness inspection:
    //     re-probe must see dead socket and return cleaned:true (not false takeover abort) while preserving 139.
    rmSync(socketPath, { force: true })
    rmSync(pidPath, { force: true })
    clearDaemonExitRecords()
    const m2Child = new EventEmitter()
    watchLaunchedDaemonExit(m2Child, ownerA)
    publishDaemonPidFile(pidPath, ownerA)
    let m2Alive = true
    let m2ShutdownSeen = false
    const m2Server = createServer((sock) => {
      if (m2ShutdownSeen) {
        // First exit probe connects, then A crashes with 139 and removes its endpoint before re-probe.
        m2Alive = false
        m2Child.emit('exit', 139, null)
        sock.destroy()
        m2Server.close()
        rmSync(socketPath, { force: true })
        rmSync(pidPath, { force: true })
        return
      }
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        for (;;) {
          const nl = buf.indexOf('\n')
          if (nl === -1) {
            break
          }
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          const msg = JSON.parse(line)
          if (msg.type === 'hello') {
            sock.write(`${JSON.stringify({ ok: true, daemonIdentity: ownerA })}\n`)
          } else if (msg.type === 'listSessions') {
            sock.write(`${JSON.stringify({ id: msg.id, ok: true, payload: { sessions: [] } })}\n`)
          } else if (msg.type === 'shutdown') {
            m2ShutdownSeen = true
            sock.destroy()
          }
        }
      })
    })
    await new Promise<void>((resolve) => m2Server.listen(socketPath, resolve))
    const m2KillSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === daemonPid && signal === 0 && !m2Alive) {
        throw errno('ESRCH')
      }
      return true
    })
    let m2Accepted = 0
    let m2Stopped = 0
    try {
      const m2Res = await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, ownerA, {
        onShutdownAccepted: () => {
          m2Accepted++
        },
        onTargetStopped: () => {
          m2Stopped++
        }
      })
      expect(m2Res).toEqual({ cleaned: true, killedCount: 0, killedRelayCount: 0 })
      expect(m2Accepted).toBe(0)
      expect(m2Stopped).toBe(1)
      expect(takeLastDaemonExit(undefined, ownerA)?.code).toBe(139)
    } finally {
      m2KillSpy.mockRestore()
      m2Server.close()
      rmSync(socketPath, { force: true })
    }

    // 1d) L1: PID reuse (signal 0 stays live) + missing socket + missing pidPath + matching watched clean exit 0:
    //     must immediately reconcile clean exit instead of timing out for 5s and rethrowing.
    rmSync(socketPath, { force: true })
    rmSync(pidPath, { force: true })
    clearDaemonExitRecords()
    const l1Child = new EventEmitter()
    watchLaunchedDaemonExit(l1Child, ownerA)
    publishDaemonPidFile(pidPath, ownerA)
    const l1Server = createServer((sock) => {
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        for (;;) {
          const nl = buf.indexOf('\n')
          if (nl === -1) {
            break
          }
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          const msg = JSON.parse(line)
          if (msg.type === 'hello') {
            sock.write(`${JSON.stringify({ ok: true, daemonIdentity: ownerA })}\n`)
          } else if (msg.type === 'listSessions') {
            sock.write(`${JSON.stringify({ id: msg.id, ok: true, payload: { sessions: [] } })}\n`)
          } else if (msg.type === 'shutdown') {
            l1Child.emit('exit', 0, null)
            sock.destroy()
            l1Server.close()
            rmSync(socketPath, { force: true })
            rmSync(pidPath, { force: true })
          }
        }
      })
    })
    await new Promise<void>((resolve) => l1Server.listen(socketPath, resolve))
    // PID reused immediately by an unrelated live process: kill(daemonPid, 0) keeps succeeding!
    const l1KillSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    let l1Accepted = 0
    let l1Stopped = 0
    try {
      const l1Res = await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, ownerA, {
        onShutdownAccepted: () => {
          l1Accepted++
        },
        onTargetStopped: () => {
          l1Stopped++
        }
      })
      expect(l1Res).toEqual({ cleaned: true, killedCount: 0, killedRelayCount: 0 })
      expect(l1Accepted).toBe(1)
      expect(l1Stopped).toBe(1)
      expect(takeLastDaemonExit(undefined, ownerA)).toBeNull()
    } finally {
      l1KillSpy.mockRestore()
      l1Server.close()
      rmSync(socketPath, { force: true })
    }

    // 1e) Round 27 M2: PID reuse leaves A's stale PID record while watched clean exit 0 arrived:
    //     verifyUnackedShutdownExit retains launch guard (rethrows original error) AND fires
    //     onShutdownAccepted + onTargetStopped + consumes exit 0.
    rmSync(socketPath, { force: true })
    rmSync(pidPath, { force: true })
    clearDaemonExitRecords()
    const m2TimeoutChild = new EventEmitter()
    watchLaunchedDaemonExit(m2TimeoutChild, ownerA)
    publishDaemonPidFile(pidPath, ownerA)
    m2TimeoutChild.emit('exit', 0, null)
    const m2TimeoutKillSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    let m2TimeoutAccepted = 0
    let m2TimeoutStopped = 0
    try {
      const verifyPromise = verifyUnackedShutdownExit({
        socketPath,
        pidPath,
        observedPid: daemonPid,
        target: ownerA,
        error: new Error('shutdown write epipe'),
        options: {
          onShutdownAccepted: () => {
            m2TimeoutAccepted++
          },
          onTargetStopped: () => {
            m2TimeoutStopped++
          }
        }
      })
      const rejection = expect(verifyPromise).rejects.toThrow('shutdown write epipe')
      await vi.advanceTimersByTimeAsync(6_000)
      await rejection
      expect(m2TimeoutAccepted).toBe(1)
      expect(m2TimeoutStopped).toBe(1)
      expect(takeLastDaemonExit(undefined, ownerA)).toBeNull()
    } finally {
      m2TimeoutKillSpy.mockRestore()
    }

    // 1f) Round 28 M1: Acknowledged A released socket/pid to live B while A finishes disposal after setImmediate:
    //     settleNonIdleShutdownExit retires A immediately, completes onTargetStopped once A exits, and keeps takeover guard.
    rmSync(socketPath, { force: true })
    rmSync(pidPath, { force: true })
    clearDaemonExitRecords()
    const m1Child = new EventEmitter()
    watchLaunchedDaemonExit(m1Child, ownerA)
    publishDaemonPidFile(pidPath, { pid: daemonPid + 3, startedAtMs: 4, launchNonce: 'live-B-m1' })
    const m1BServer = createServer((sock) => sock.resume())
    await new Promise<void>((resolve) => m1BServer.listen(socketPath, resolve))
    let m1AAlive = true
    const m1DrainKillSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === daemonPid && signal === 0 && !m1AAlive) {
        throw errno('ESRCH')
      }
      return true
    })
    let m1DrainAccepted = 0
    let m1DrainStopped = 0
    try {
      const acceptedGate = Promise.withResolvers<void>()
      const settlePromise = settleNonIdleShutdownExit({
        socketPath,
        pidPath,
        observedPid: daemonPid,
        target: ownerA,
        shutdownAccepted: true,
        unackedShutdownVerified: false,
        options: {
          onShutdownAccepted: () => {
            m1DrainAccepted++
            acceptedGate.resolve()
          },
          onTargetStopped: () => {
            m1DrainStopped++
          }
        }
      })
      const rejection = expect(settlePromise).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      await acceptedGate.promise
      expect(m1DrainAccepted).toBe(1)
      expect(m1DrainStopped).toBe(0)
      m1AAlive = false
      m1Child.emit('exit', 0, null)
      await vi.advanceTimersByTimeAsync(100)
      await rejection
      expect(m1DrainAccepted).toBe(1)
      expect(m1DrainStopped).toBe(1)

      // 1g) Round 29 M1a: Lost shutdown reply + B takeover while A drains for 95ms then exits code 0:
      //     verifyUnackedShutdownExit waits boundedly, retires A, runs onTargetStopped, and keeps takeover guard.
      clearDaemonExitRecords()
      const lostChild = new EventEmitter()
      watchLaunchedDaemonExit(lostChild, ownerA)
      m1AAlive = true
      let lostAccepted = 0
      let lostStopped = 0
      const lostPromise = verifyUnackedShutdownExit({
        socketPath,
        pidPath,
        observedPid: daemonPid,
        target: ownerA,
        error: new Error('lost reply'),
        options: {
          onShutdownAccepted: () => {
            lostAccepted++
          },
          onTargetStopped: () => {
            lostStopped++
          }
        }
      })
      const lostRejection = expect(lostPromise).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(95)
      m1AAlive = false
      lostChild.emit('exit', 0, null)
      await vi.advanceTimersByTimeAsync(100)
      await lostRejection
      expect(lostAccepted).toBe(1)
      expect(lostStopped).toBe(1)
      expect(takeLastDaemonExit(undefined, ownerA)).toBeNull()
    } finally {
      m1DrainKillSpy.mockRestore()
      await new Promise<void>((resolve) => m1BServer.close(() => resolve()))
      rmSync(socketPath, { force: true })
    }

    // 2) Acknowledged A exits cleanly, but successor B claims socketPath before the first exit probe:
    //    must fire both onShutdownAccepted and onTargetStopped BEFORE throwing DaemonEndpointOwnershipError.
    rmSync(socketPath, { force: true })
    rmSync(pidPath, { force: true })
    publishDaemonPidFile(pidPath, ownerA)
    let aAlive = true
    const ownerB = { pid: daemonPid + 1, startedAtMs: 2, launchNonce: 'successor-B' }
    const takeoverServerB = createServer((sock) => {
      sock.resume()
    })
    const takeoverServerA = createServer((sock) => {
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        for (;;) {
          const nl = buf.indexOf('\n')
          if (nl === -1) {
            break
          }
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          const msg = JSON.parse(line)
          if (msg.type === 'hello') {
            sock.write(`${JSON.stringify({ ok: true, daemonIdentity: ownerA })}\n`)
          } else if (msg.type === 'listSessions') {
            sock.write(`${JSON.stringify({ id: msg.id, ok: true, payload: { sessions: [] } })}\n`)
          } else if (msg.type === 'shutdown') {
            aAlive = false
            takeoverServerA.close()
            rmSync(socketPath, { force: true })
            rmSync(pidPath, { force: true })
            publishDaemonPidFile(pidPath, ownerB)
            takeoverServerB.listen(socketPath, () => {
              sock.write(`${JSON.stringify({ id: msg.id, ok: true, payload: {} })}\n`)
            })
          }
        }
      })
    })
    await new Promise<void>((resolve) => takeoverServerA.listen(socketPath, resolve))
    const takeoverKillSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === daemonPid && signal === 0 && !aAlive) {
        throw errno('ESRCH')
      }
      return true
    })
    let ackTakeoverAccepted = 0
    let ackTakeoverStopped = 0
    try {
      await expect(
        cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, ownerA, {
          onShutdownAccepted: () => {
            ackTakeoverAccepted++
          },
          onTargetStopped: () => {
            ackTakeoverStopped++
          }
        })
      ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(ackTakeoverAccepted).toBe(1)
      expect(ackTakeoverStopped).toBe(1)
    } finally {
      takeoverKillSpy.mockRestore()
      takeoverServerA.close()
      await new Promise<void>((resolve) => takeoverServerB.close(() => resolve()))
      rmSync(socketPath, { force: true })
    }

    // 3) Owned hello timeout + SIGTERM ESRCH (owner already gone): returns cleaned:true and fires
    //    onTargetStopped WITHOUT firing onShutdownAccepted (preserves crash attribution).
    rmSync(socketPath, { force: true })
    rmSync(pidPath, { force: true })
    publishDaemonPidFile(pidPath, ownerA)
    const hungServer = createServer((sock) => {
      sock.resume()
    })
    await new Promise<void>((resolve) => hungServer.listen(socketPath, resolve))
    vi.mocked(inspectDaemonProcessIdentity).mockResolvedValue('match')
    const esrchEnsureSpy = vi
      .spyOn(DaemonClient.prototype, 'ensureConnected')
      .mockImplementation(async () => {
        await new Promise<void>((resolve) => hungServer.close(() => resolve()))
        rmSync(socketPath, { force: true })
        throw new DaemonHelloTimeoutError('hello timed out')
      })
    const esrchKillSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw errno('ESRCH')
    })
    let esrchAccepted = 0
    let esrchStopped = 0
    try {
      const esrchRes = await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, ownerA, {
        ownedLaunchNonce: ownerA.launchNonce,
        onShutdownAccepted: () => {
          esrchAccepted++
        },
        onTargetStopped: () => {
          esrchStopped++
        }
      })
      expect(esrchRes).toEqual({ cleaned: true, killedCount: 0, killedRelayCount: 0 })
      expect(esrchAccepted).toBe(0)
      expect(esrchStopped).toBe(1)
    } finally {
      esrchEnsureSpy.mockRestore()
      esrchKillSpy.mockRestore()
      hungServer.close()
      rmSync(socketPath, { force: true })
    }

    // 4) Hung hello fallback: killStaleDaemon proves SIGTERM killed A while successor B already owns the socket.
    //    cleanupDaemonForProtocol must fire both onShutdownAccepted and onTargetStopped BEFORE throwing.
    rmSync(socketPath, { force: true })
    rmSync(pidPath, { force: true })
    publishDaemonPidFile(pidPath, ownerA)
    const successorServer = createServer((sock) => {
      sock.resume()
    })
    await new Promise<void>((resolve) => successorServer.listen(socketPath, resolve))
    vi.mocked(inspectDaemonProcessIdentity).mockResolvedValue('match')
    const ensureSpy = vi
      .spyOn(DaemonClient.prototype, 'ensureConnected')
      .mockRejectedValue(new DaemonHelloTimeoutError('hello timed out'))
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === daemonPid && signal === 'SIGTERM') {
        return true
      }
      throw errno('ESRCH')
    })
    let acceptedBeforeThrow = 0
    let stoppedBeforeThrow = 0
    try {
      await expect(
        cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, ownerA, {
          ownedLaunchNonce: ownerA.launchNonce,
          onShutdownAccepted: () => {
            acceptedBeforeThrow++
          },
          onTargetStopped: () => {
            stoppedBeforeThrow++
          }
        })
      ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(acceptedBeforeThrow).toBe(1)
      expect(stoppedBeforeThrow).toBe(1)
    } finally {
      ensureSpy.mockRestore()
      killSpy.mockRestore()
      await new Promise<void>((resolve) => successorServer.close(() => resolve()))
      rmSync(socketPath, { force: true })
    }
  })
})
