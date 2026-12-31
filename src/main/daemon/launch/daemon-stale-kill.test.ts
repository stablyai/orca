import { spawn, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as evidence from '../endpoint/identity/daemon-incarnation-evidence'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import type * as pidIdentity from '../endpoint/identity/daemon-pid-identity'
import { inspectDaemonProcessIdentity } from '../endpoint/identity/daemon-pid-identity'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import type { SocketProbeOutcome } from '../endpoint/publication/daemon-endpoint-probe'
import * as endpoint from '../endpoint/publication/daemon-endpoint-probe'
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
import { prepareDaemonReplacement } from './daemon-replacement-preflight'
import { isPidExited } from './daemon-identified-stop'
import { shouldPreserveDaemonWork } from './daemon-hosted-work'
import { killStaleDaemon } from './daemon-stale-kill'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './daemon-protocol-cleanup'

vi.mock('../endpoint/identity/daemon-pid-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof pidIdentity>()
  return {
    ...actual,
    inspectDaemonProcessIdentity: vi.fn(actual.inspectDaemonProcessIdentity)
  }
})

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

it('allows a reconnect to replace an exited daemon only after a conclusive endpoint probe', async () => {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'orca-reconnect-'))
  const owner = { pid: 4_242_424, startedAtMs: 1, launchNonce: 'kept' }
  const pidPath = getDaemonPidPath(runtimeDir)
  const kept = { shutdown: async () => {} }
  const prepare = (initialOwner = owner) =>
    prepareDaemonReplacement({
      runtimeDir,
      socketPath: getDaemonSocketPath(runtimeDir),
      tokenPath: getDaemonTokenPath(runtimeDir),
      entryPath: 'daemon-entry.js',
      recoveryDeadlineMs: 0,
      attributedReason: null,
      initialOwner,
      adoptionIdentity: null,
      releaseAdoptionClient: () => {},
      takeAdoptionClient: () => null,
      preserveDaemon: async () => kept,
      adoptOnly: true,
      launchNonce: 'replacement'
    })
  try {
    const record = JSON.stringify(owner)
    writeFileSync(pidPath, record)
    using probe = vi.spyOn(endpoint, 'probeSocketConnect').mockResolvedValue('unknown')
    await expect(prepare()).resolves.toBe(kept)
    expect(readFileSync(pidPath, 'utf8')).toBe(record)
    probe.mockRestore()
    const live = { ...owner, pid: process.pid }
    using identity = vi.spyOn(evidence, 'probeDaemonProcessIdentity').mockResolvedValue({
      state: 'present',
      reason: 'linux_identity_match',
      evidenceSources: ['endpoint_identity']
    })
    writeFileSync(pidPath, JSON.stringify(live))
    await expect(prepare(live)).resolves.toBe(kept)
    expect(readFileSync(pidPath, 'utf8')).toBe(JSON.stringify(live))
    // Same live PID, different process: the stale record must no longer block recovery.
    identity.mockResolvedValue({
      state: 'gone',
      reason: 'linux_start_ticks_mismatch',
      evidenceSources: ['linux_proc_stat'],
      exactIncarnation: { identity: live }
    })
    await expect(prepare(live)).resolves.toBeNull()
    expect(existsSync(pidPath)).toBe(false)
    identity.mockRestore()
    writeFileSync(pidPath, record)
    await expect(prepare()).resolves.toBeNull()
    expect(existsSync(pidPath)).toBe(false)
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true })
  }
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

// Real processes: a daemon that accepts connections but never answers, beside its detached terminal host.
describe.skipIf(process.platform === 'win32')('replacing a daemon that stopped answering', () => {
  const NO_TERMINAL = '{ echo ready; exec sleep 120; }'
  // `script` relays "ready" from inside the terminal, so the terminal exists by then.
  const SHELL_IN_TERMINAL =
    process.platform === 'darwin'
      ? "script -q /dev/null sh -c 'echo ready; exec sleep 120'"
      : "script -qc 'echo ready; exec sleep 120' /dev/null"
  const SILENT = '() => {}'
  const CLOSES = '(socket) => socket.destroy()'
  const REJECTS = `(socket) => socket.on('error', () => {}).once('data', () =>
    socket.end(JSON.stringify({ type: 'hello', ok: false, error: 'Invalid token' }) + '\\n'))`
  const daemonThat = (onConnection: string) => `
    const { spawn } = require('node:child_process')
    const [socketPath, , child] = process.argv.slice(2)
    require('node:net').createServer(${onConnection}).listen(socketPath, () => {
      if (child) spawn(child, ['120'], { stdio: 'ignore' })
      process.stdout.write('ready')
    })`
  let dir = ''
  let children: ChildProcess[] = []

  const start = (program: string, args: string[]): ChildProcess => {
    const child = spawn(program, args, { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    children.push(child)
    return child
  }
  const ready = (child: ChildProcess) =>
    new Promise<void>((resolve, reject) => {
      child.stdout?.once('data', () => resolve())
      child.once('error', reject)
      child.once('exit', () => reject(new Error('exited before it was ready')))
    })
  const isRunning = (child: ChildProcess) => child.exitCode === null && child.signalCode === null

  beforeEach(() => {
    vi.mocked(inspectDaemonProcessIdentity).mockReset()
    dir = mkdtempSync(join(tmpdir(), 'orca-silent-daemon-'))
    children = []
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    for (const { pid } of children) {
      try {
        process.kill(-pid!, 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
    clearDaemonExitRecords()
    rmSync(getDaemonSocketPath(dir), { force: true })
    rmSync(dir, { recursive: true, force: true })
  })

  it.each([
    { running: 'a shell', hostRuns: SHELL_IN_TERMINAL, daemonRuns: '', survives: true },
    {
      running: 'a chat agent',
      hostRuns: NO_TERMINAL,
      daemonRuns: 'orca-provider-exec',
      survives: true
    },
    {
      running: 'only its own helpers',
      hostRuns: NO_TERMINAL,
      daemonRuns: 'orca-process-query',
      survives: false
    },
    {
      running: 'a shell nobody can reach, its endpoint being gone',
      hostRuns: SHELL_IN_TERMINAL,
      daemonRuns: '',
      endpointGone: true,
      survives: false
    },
    {
      running: 'a shell, where nobody can confirm a restart',
      hostRuns: SHELL_IN_TERMINAL,
      daemonRuns: '',
      headless: true,
      survives: false
    },
    {
      running: 'a shell on a server configured to preserve work',
      hostRuns: SHELL_IN_TERMINAL,
      daemonRuns: '',
      headless: true,
      preserveWork: '1',
      survives: true
    },
    {
      running: 'a shell, but closes every connection',
      hostRuns: SHELL_IN_TERMINAL,
      daemonRuns: '',
      onConnection: CLOSES,
      survives: false
    },
    {
      running: 'a shell, but rejects the hello',
      hostRuns: SHELL_IN_TERMINAL,
      daemonRuns: '',
      onConnection: REJECTS,
      survives: false
    },
    {
      running: 'a shell, but accepts no connection',
      hostRuns: SHELL_IN_TERMINAL,
      daemonRuns: '',
      acceptedConnections: 0,
      survives: true
    },
    {
      running: 'a shell, but closes connections until it accepts no more',
      hostRuns: SHELL_IN_TERMINAL,
      daemonRuns: '',
      onConnection: CLOSES,
      // The health check, the first session count and the probe before the second count.
      acceptedConnections: 3,
      survives: false
    }
  ])(
    'keeps it: $survives, when it runs $running',
    { timeout: 60_000 },
    async ({
      hostRuns,
      daemonRuns,
      onConnection,
      endpointGone,
      headless,
      preserveWork,
      acceptedConnections = Infinity,
      survives
    }) => {
      const socketPath = getDaemonSocketPath(dir)
      const tokenPath = getDaemonTokenPath(dir)
      const at = (name: string) => join(dir, name)
      writeFileSync(tokenPath, 'token', { mode: 0o600 })
      writeFileSync(at('daemon-entry.js'), daemonThat(onConnection ?? SILENT))
      symlinkSync('/bin/bash', at('orca-terminal-host'))
      if (daemonRuns) {
        symlinkSync('/bin/sleep', at(daemonRuns))
      }
      const host = start(at('orca-terminal-host'), ['-c', `${hostRuns} & wait`])
      const startedAtMs = Date.now()
      const daemon = start(process.execPath, [
        at('daemon-entry.js'),
        socketPath,
        tokenPath,
        ...(daemonRuns ? [at(daemonRuns)] : [])
      ])
      await Promise.all([ready(host), ready(daemon)])
      writeFileSync(at('pty-host-v2.pid'), JSON.stringify({ pid: host.pid }))
      publishDaemonPidFile(getDaemonPidPath(dir), { pid: daemon.pid!, startedAtMs })
      if (endpointGone) {
        rmSync(socketPath)
      }
      const kept = { shutdown: async () => {} }
      let connections = 0
      const connect = Socket.prototype.connect
      // Like a Windows pipe without a free instance: the connect neither succeeds nor fails.
      using _connects = vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (
        this: Socket,
        ...args: unknown[]
      ) {
        const isHeld =
          JSON.stringify(args).includes(JSON.stringify(socketPath)) &&
          !isPidExited(daemon.pid!) &&
          ++connections > acceptedConnections
        return isHeld ? this : Reflect.apply(connect, this, args)
      })

      vi.stubEnv('ORCA_SERVE_PRESERVE_DAEMON_WORK', preserveWork)
      const result = await prepareDaemonReplacement({
        runtimeDir: dir,
        socketPath,
        tokenPath,
        entryPath: at('daemon-entry.js'),
        // Long enough for one full connection attempt after the 3-second health check.
        recoveryDeadlineMs: Date.now() + 5_000,
        attributedReason: null,
        preserveUnresponsiveWork: shouldPreserveDaemonWork(headless === true),
        initialOwner: await incarnation.readDaemonPidRecordAsync(getDaemonPidPath(dir)),
        adoptionIdentity: null,
        releaseAdoptionClient: () => {},
        takeAdoptionClient: () => null,
        preserveDaemon: async () => kept,
        launchNonce: 'next-daemon'
      })

      expect(result).toBe(survives ? kept : null)
      expect(isRunning(daemon)).toBe(survives)
      expect(isRunning(host)).toBe(true)
      expect(connections > acceptedConnections).toBe(acceptedConnections !== Infinity)
    }
  )
})
