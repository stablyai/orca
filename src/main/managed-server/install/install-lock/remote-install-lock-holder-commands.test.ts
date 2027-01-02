// Run the holder, fence, probe and steal scripts in /bin/sh against a real kernel lock.
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcadHostTransport } from '../orcad-host-transport'
import { startSshInstallLockHolder } from './remote-install-lock-holder'
import type { RemoteCommandChannel } from '../remote-install-transport'
import {
  posixStealInstallLockCommand,
  tryCreateInstallLockCommand
} from './remote-install-lock-commands'
import {
  INSTALL_LOCK_HOLDER_FILENAME,
  installLockFenceStatement,
  installLockHolderCommand,
  installLockHolderExitedProbeCommand,
  installLockHolderUnmarkCommand,
  installLockReleaseGate,
  parseInstallLockHolderExit
} from './remote-install-lock-holder-commands'
import {
  ORCAD_FENCE_LOST_EXIT,
  ORCAD_FENCE_LOST_MARKER,
  posixOrcadFenceGuard,
  runWithOrcadFence
} from '../../activation/orcad-activation-fence-scope'
import {
  captureOrcadStateSnapshotCommand,
  parseOrcadSnapshotCapture
} from '../../host-state/orcad-state-snapshot'
import { orcadLaunchCommand } from '../launch/orcad-remote-launch'
import { getRemoteHostPlatform } from '../../../ssh/remote-host/ssh-remote-platform'

const host = getRemoteHostPlatform('linux-x64')
const OWNER = '.orca-fence-owner'
const first = { fileName: OWNER, token: 't-first' }
const second = { fileName: OWNER, token: 't-second' }
const hasFlock =
  process.platform !== 'win32' && spawnSync('/bin/sh', ['-c', 'command -v flock']).status === 0

const roots: string[] = []
const children: ChildProcessWithoutNullStreams[] = []
afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function lockOwnedBy(token: string): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-lock-holder-'))
  roots.push(root)
  const lock = join(root, '.install-lock')
  mkdirSync(lock)
  writeFileSync(join(lock, OWNER), token)
  return lock
}

function sh(command: string, env?: NodeJS.ProcessEnv): { code: number | null; stdout: string } {
  const result = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', env })
  return { code: result.status, stdout: result.stdout.trim() }
}

function start(command: string, env?: NodeJS.ProcessEnv): ChildProcessWithoutNullStreams {
  const child = spawn('/bin/sh', ['-c', command], { env })
  children.push(child)
  return child
}

function line(child: ChildProcessWithoutNullStreams, expected: string): Promise<boolean> {
  return new Promise((resolve) => {
    let out = ''
    const onData = (chunk: Buffer): void => {
      out += chunk.toString()
      if (out.split('\n').includes(expected)) {
        child.stdout.off('data', onData)
        resolve(true)
      }
    }
    child.stdout.on('data', onData)
    child.once('exit', () => resolve(out.split('\n').includes(expected)))
  })
}

function exited(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  return child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve(child.exitCode)
    : new Promise((resolve) => child.once('exit', (code) => resolve(code)))
}

async function holdLock(lock: string): Promise<ChildProcessWithoutNullStreams> {
  return holdLockAs(lock, first)
}

async function holdLockAs(
  lock: string,
  owner: typeof first
): Promise<ChildProcessWithoutNullStreams> {
  const holder = start(installLockHolderCommand(lock, owner))
  expect(await line(holder, 'HOLDER_READY')).toBe(true)
  holder.stdin.write('mark\n')
  expect(await line(holder, 'HOLDER_HELD')).toBe(true)
  return holder
}

const probe = (lock: string): string => sh(installLockHolderExitedProbeCommand(lock, OWNER)).stdout

function stealAs(
  lock: string,
  seen: ReturnType<typeof parseInstallLockHolderExit>,
  staleAfterSeconds = 20 * 60
): string {
  return sh(
    posixStealInstallLockCommand(
      host,
      lock,
      staleAfterSeconds,
      second,
      undefined,
      seen ?? undefined
    )
  ).stdout
}

describe.skipIf(!hasFlock)('flock-backed install lock, run for real', () => {
  it('keeps a live holder from being taken over, then reclaims it once the holder exits', async () => {
    const lock = lockOwnedBy('t-first')
    const holder = await holdLock(lock)
    expect(readFileSync(join(lock, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe('held')
    expect(probe(lock)).toBe('')
    // Even a forged proof cannot take a lock whose holder still holds it.
    // GNU stat first, then BSD stat (macOS), as the lock commands read it.
    const lockKey = sh(`stat -c %Y:%i '${lock}' 2>/dev/null || stat -f %m:%i '${lock}'`).stdout
    expect(stealAs(lock, { dirKey: lockKey, token: 't-first' })).toBe('BUSY')

    holder.stdin.end()
    expect(await exited(holder)).toBe(0)
    const seen = parseInstallLockHolderExit(probe(lock))
    expect(seen).toEqual({ dirKey: lockKey, token: 't-first' })
    expect(stealAs(lock, seen)).toBe('HOLDER_EXITED_OK')
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-second')
    // The successor's fresh lock is unmarked until its own holder marks it.
    expect(probe(lock)).toBe('')
  })

  it('waits for a fenced command the dead owner left running', async () => {
    const lock = lockOwnedBy('t-first')
    const holder = await holdLock(lock)
    const fence = installLockFenceStatement(lock, first)
    const straggler = start(`${fence} echo STARTED; sleep 2`)
    expect(await line(straggler, 'STARTED')).toBe(true)
    holder.stdin.end()
    await exited(holder)
    expect(probe(lock)).toBe('')
    expect(await exited(straggler)).toBe(0)
    expect(parseInstallLockHolderExit(probe(lock))).not.toBeNull()
  })

  it('fails a displaced owner fenced command', async () => {
    const lock = lockOwnedBy('t-first')
    const holder = await holdLock(lock)
    expect(sh(`${installLockFenceStatement(lock, first)} echo RAN`).stdout).toBe('RAN')
    holder.stdin.end()
    await exited(holder)
    expect(stealAs(lock, parseInstallLockHolderExit(probe(lock)))).toBe('HOLDER_EXITED_OK')
    const late = sh(`${installLockFenceStatement(lock, first)} echo RAN`)
    expect(late).toEqual({ code: 75, stdout: '' })
  })

  it('prints the fence-lost marker and takes the lock before the token test on activation fences', async () => {
    const lock = lockOwnedBy('t-first')
    const holder = await holdLock(lock)
    const guard = posixOrcadFenceGuard({ lockDir: lock, token: 't-first', flockBacked: true })
    expect(sh(`${guard} echo RAN`)).toEqual({ code: 0, stdout: 'RAN' })
    holder.stdin.end()
    await exited(holder)
    // Remove .holder-flock while .orca-fence-owner still names t-first: lock check runs first and prints marker.
    rmSync(join(lock, INSTALL_LOCK_HOLDER_FILENAME))
    const missingHolder = sh(`${guard} echo RAN`)
    expect(missingHolder).toEqual({ code: ORCAD_FENCE_LOST_EXIT, stdout: ORCAD_FENCE_LOST_MARKER })
  })

  it('stops holder attempts at once on a flock error instead of retrying as busy', async () => {
    const lock = lockOwnedBy('t-first')
    const fakeBin = mkdtempSync(join(tmpdir(), 'orca-fake-flock-'))
    roots.push(fakeBin)
    const callsFile = join(fakeBin, 'calls')
    writeFileSync(
      join(fakeBin, 'flock'),
      `#!/bin/sh\necho call >> '${callsFile}'\necho "flock: operation not supported" >&2\nexit 1\n`
    )
    chmodSync(join(fakeBin, 'flock'), 0o755)
    const result = sh(installLockHolderCommand(lock, first), {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? '/usr/bin:/bin'}`
    })
    expect(result).toEqual({ code: 0, stdout: '' })
    expect(readFileSync(callsFile, 'utf8').trim().split('\n')).toHaveLength(1)
    expect(readFileSync(join(lock, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe('')
  })

  it('still waits on busy when unrelated stderr is printed alongside flock', async () => {
    const lock = lockOwnedBy('t-first')
    const holder = await holdLock(lock)
    holder.stdin.end()
    await exited(holder)
    const realFlock = sh('command -v flock').stdout
    const fakeBin = mkdtempSync(join(tmpdir(), 'orca-noisy-flock-'))
    roots.push(fakeBin)
    writeFileSync(
      join(fakeBin, 'flock'),
      `#!/bin/sh\necho "ERROR: ld.so: object '/missing.so' from LD_PRELOAD cannot be preloaded: ignored." >&2\nexec '${realFlock}' "$@"\n`
    )
    chmodSync(join(fakeBin, 'flock'), 0o755)
    const holderFile = join(lock, INSTALL_LOCK_HOLDER_FILENAME)
    // Hold an exclusive lock briefly (like a contender's probe) so the fenced command hits busy once.
    const probeLock = start(`exec 8<'${holderFile}' && flock -x 8 && echo LOCKED && sleep 1.2`)
    expect(await line(probeLock, 'LOCKED')).toBe(true)
    const guard = posixOrcadFenceGuard({ lockDir: lock, token: 't-first', flockBacked: true })
    const result = sh(`${guard} echo RAN`, {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? '/usr/bin:/bin'}`
    })
    await exited(probeLock)
    expect(result).toEqual({ code: 0, stdout: 'RAN' })
  })

  it('releases fd 7 immediately after a fenced state copy (heartbeat does not keep the lock)', async () => {
    const lock = lockOwnedBy('t-first')
    const root = mkdtempSync(join(tmpdir(), 'orca-snapshot-fd7-'))
    roots.push(root)
    const userDataDir = join(root, 'userdata')
    const snapshotDir = join(root, 'snapshots', 'pre-1')
    const baseDir = join(root, '.orca-remote')
    mkdirSync(join(userDataDir, 'profiles'), { recursive: true })
    writeFileSync(join(userDataDir, 'profiles', 'state.json'), '{"v":1}')
    const holder = await holdLock(lock)
    const fence = { lockDir: lock, token: 't-first', flockBacked: true }
    const cmd = await runWithOrcadFence(fence, async () =>
      captureOrcadStateSnapshotCommand(host, userDataDir, snapshotDir, baseDir)
    )
    const copy = sh(`${posixOrcadFenceGuard(fence)} ${cmd}`)
    expect(copy.code).toBe(0)
    expect(parseOrcadSnapshotCapture(copy.stdout)).toBe('captured')
    holder.stdin.end()
    await exited(holder)
    // Non-blocking exclusive probe succeeds immediately only when no child kept fd 7.
    expect(parseInstallLockHolderExit(probe(lock))).not.toBeNull()
    expect(sh(installLockReleaseGate(lock, first))).toEqual({ code: 0, stdout: '' })
  })

  it.each(['nohup', 'setsid'] as const)(
    'does not let a launched server (%s) inherit fd 7',
    async (detach) => {
      const lock = lockOwnedBy('t-first')
      const root = mkdtempSync(join(tmpdir(), `orca-launch-fd7-${detach}-`))
      roots.push(root)
      const slotDir = join(root, 'orcad-1.0.0')
      const userDataDir = join(root, 'userdata')
      mkdirSync(slotDir, { recursive: true })
      mkdirSync(userDataDir, { recursive: true })
      writeFileSync(join(slotDir, 'orcad.js'), 'setTimeout(() => {}, 30_000)\n')
      const holder = await holdLock(lock)
      const fence = { lockDir: lock, token: 't-first', flockBacked: true }
      const launch = orcadLaunchCommand(
        host,
        {
          remoteInstallDir: slotDir,
          nodePath: process.execPath,
          fullVersion: '1.0.0',
          userDataDir,
          bindHost: '127.0.0.1',
          port: 0,
          activationRoot: join(root, '.orcad-activation-transaction')
        },
        detach
      )
      const res = sh(`${posixOrcadFenceGuard(fence)} ${launch}`)
      expect(res.code).toBe(0)
      const pid = Number(readFileSync(join(slotDir, '.orcad-pid'), 'utf8').trim())
      expect(Number.isInteger(pid) && pid > 0).toBe(true)
      try {
        // Server is still alive.
        expect(() => process.kill(pid, 0)).not.toThrow()
        holder.stdin.end()
        await exited(holder)
        // Lock must be free immediately even while the launched server keeps running.
        expect(parseInstallLockHolderExit(probe(lock))).not.toBeNull()
        expect(sh(installLockReleaseGate(lock, first))).toEqual({ code: 0, stdout: '' })
      } finally {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Already exited.
        }
      }
    }
  )

  it('lets only one of several concurrent contenders take a gone holder', async () => {
    const lock = lockOwnedBy('t-first')
    const holder = await holdLock(lock)
    holder.stdin.end()
    expect(await exited(holder)).toBe(0)
    const seen = parseInstallLockHolderExit(probe(lock)) ?? undefined
    expect(seen?.token).toBe(first.token)
    const outcomes = await Promise.all(
      Array.from({ length: 6 }, (_, index) => {
        const token = `contender-${index + 1}`
        const owner = { fileName: OWNER, token }
        const command = posixStealInstallLockCommand(host, lock, 20 * 60, owner, undefined, seen)
        return new Promise<{ token: string; code: number | null; stdout: string; stderr: string }>(
          (resolve, reject) => {
            const child = start(command)
            let stdout = ''
            let stderr = ''
            child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
            child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
            child.once('error', reject)
            child.once('close', (code) => resolve({ token, code, stdout, stderr }))
          }
        )
      })
    )
    for (const { token, code, stderr } of outcomes) {
      expect({ code, stderr }, token).toEqual({ code: 0, stderr: '' })
    }
    expect(outcomes.map(({ stdout }) => stdout).sort()).toEqual([
      'BUSY\n',
      'BUSY\n',
      'BUSY\n',
      'BUSY\n',
      'BUSY\n',
      'HOLDER_EXITED_OK\n'
    ])
    const winner = outcomes.find(({ stdout }) => stdout === 'HOLDER_EXITED_OK\n')
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe(winner?.token)
  })

  // These three tests each wait 10-15s on real flock timeouts; run them concurrently with isolated cleanup.
  describe.concurrent('real flock timeout boundaries', () => {
    // A test that times out never reaches its own `finally`, so each scope also cleans up when the test ends,
    // however it ends: a hung shell must not outlive the run.
    function createIsolatedScope(onTestFinished: (cleanup: () => void) => void) {
      const localRoots: string[] = []
      const localChildren: ChildProcessWithoutNullStreams[] = []
      const localLockOwnedBy = (token: string): string => {
        const root = mkdtempSync(join(tmpdir(), 'orca-lock-holder-'))
        localRoots.push(root)
        const lock = join(root, '.install-lock')
        mkdirSync(lock)
        writeFileSync(join(lock, OWNER), token)
        return lock
      }
      const localStart = (
        command: string,
        env?: NodeJS.ProcessEnv
      ): ChildProcessWithoutNullStreams => {
        const child = spawn('/bin/sh', ['-c', command], { env })
        localChildren.push(child)
        return child
      }
      const localHoldLock = async (lock: string): Promise<ChildProcessWithoutNullStreams> => {
        const holder = localStart(installLockHolderCommand(lock, first))
        expect(await line(holder, 'HOLDER_READY')).toBe(true)
        holder.stdin.write('mark\n')
        expect(await line(holder, 'HOLDER_HELD')).toBe(true)
        return holder
      }
      const cleanup = (): void => {
        for (const child of localChildren.splice(0)) {
          child.kill('SIGKILL')
        }
        for (const root of localRoots.splice(0)) {
          rmSync(root, { recursive: true, force: true })
        }
      }
      onTestFinished(cleanup)
      return { localLockOwnedBy, localStart, localHoldLock, cleanup }
    }

    // The unmark checks the pid only after its real flock wait of about 15 seconds.
    it('never kills a process that reused the holder pid', async ({ onTestFinished }) => {
      const { localLockOwnedBy, localStart, localHoldLock, cleanup } =
        createIsolatedScope(onTestFinished)
      try {
        const lock = localLockOwnedBy('t-first')
        const holder = await localHoldLock(lock)
        // A leftover fenced command keeps the lock busy past the unmark wait.
        const straggler = localStart(
          `${installLockFenceStatement(lock, first)} echo STARTED; sleep 30`
        )
        expect(await line(straggler, 'STARTED')).toBe(true)
        holder.stdin.end()
        await exited(holder)
        // The holder's pid now names a bystander, even one whose command line carries the token.
        const bystander = localStart('sleep 60; echo t-first')
        writeFileSync(join(lock, '.holder-pid'), String(bystander.pid))
        expect(await exited(localStart(installLockHolderUnmarkCommand(lock, first)))).toBe(0)
        expect(bystander.exitCode === null && bystander.signalCode === null).toBe(true)
        expect(straggler.exitCode === null && straggler.signalCode === null).toBe(true)
        expect(readFileSync(join(lock, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe('')
      } finally {
        cleanup()
      }
    }, 30_000)
  })
})

function makeMemoryChannel(
  onWrite?: (chunk: string, channel: RemoteCommandChannel, stderr: Duplex) => void
): { channel: RemoteCommandChannel; stderr: Duplex } {
  const stderr = new Duplex({
    read() {},
    write(_c, _e, cb) {
      cb()
    }
  })
  const duplex = new Duplex({
    emitClose: false,
    read() {},
    write(chunk: Buffer, _encoding, cb) {
      onWrite?.(chunk.toString(), channel, stderr)
      cb()
    }
  })
  const channel: RemoteCommandChannel = Object.assign(duplex, {
    stdin: duplex,
    stderr,
    close: () => {
      queueMicrotask(() => channel.emit('close', 0))
    }
  })
  return { channel, stderr }
}

function makeMemorySshTransport(
  onExec: (command: string, index: number) => RemoteCommandChannel
): OrcadHostTransport & { canRunConcurrentExecCommands(): boolean } {
  let calls = 0
  return {
    getTarget: () => ({ id: 's', label: 's', host: 'h', port: 22, username: 'u' }),
    usesSystemSshTransport: () => false,
    getConnectGeneration: () => 1,
    canRunConcurrentExecCommands: () => true,
    exec: async (command) => onExec(command, ++calls),
    writeFile: async () => {},
    uploadDirectory: async () => {}
  }
}

describe('SSH lock holder packet scanning', () => {
  it('keeps scanning work per packet flat as login stdout and stderr grow', async () => {
    const runScan = async (packets: number, withNewline: boolean): Promise<number> => {
      let chars = 0
      const origSplit = RegExp.prototype[Symbol.split]
      const origLower = String.prototype.toLowerCase
      const splitSpy = vi.spyOn(RegExp.prototype, Symbol.split).mockImplementation(function (
        this: RegExp,
        str: string,
        limit?: number
      ) {
        if (this.source === '\\r?\\n') {
          chars += str.length
        }
        return origSplit.call(this, str, limit)
      })
      const lowerSpy = vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (
        this: string
      ) {
        chars += this.length
        return origLower.call(this)
      })
      try {
        const piece = withNewline ? `${'x'.repeat(79)}\n` : 'x'.repeat(80)
        const conn = makeMemorySshTransport((_cmd, index) => {
          const { channel, stderr } = makeMemoryChannel((chunk, ch) => {
            if (index === 1 && chunk.includes('mark')) {
              setImmediate(() => ch.emit('data', 'HOLDER_HELD\n'))
            }
          })
          setImmediate(() => {
            for (let i = 0; i < packets; i++) {
              channel.emit('data', piece)
              stderr.emit('data', piece)
            }
            if (index === 1) {
              channel.emit('data', '\nHOLDER_READY\n')
            } else if (index === 2) {
              channel.emit('data', '\nHOLDER_PROBE_READY\n')
            } else {
              channel.emit('exit', 0)
              channel.emit('close', 0)
            }
          })
          return channel
        })
        const holder = await startSshInstallLockHolder({ conn, host }, '/tmp/lock', first)
        expect(holder).not.toBeNull()
        holder?.release()
        return chars
      } finally {
        splitSpy.mockRestore()
        lowerSpy.mockRestore()
      }
    }

    for (const withNewline of [true, false]) {
      const charsN = await runScan(100, withNewline)
      const chars10N = await runScan(1_000, withNewline)
      expect(chars10N).toBeLessThan(charsN * 15)
    }
  })

  it('handles answers with CRLF and refusal text split across packets', async () => {
    const okConn = makeMemorySshTransport((_cmd, index) => {
      const { channel } = makeMemoryChannel((chunk, ch) => {
        if (index === 1 && chunk.includes('mark')) {
          setImmediate(() => {
            ch.emit('data', 'HOLDER_')
            ch.emit('data', 'HELD\r\n')
          })
        }
      })
      setImmediate(() => {
        if (index === 1) {
          channel.emit('data', 'welcome')
          channel.emit('data', '\r\nHOLDER_')
          channel.emit('data', 'READY\r')
          channel.emit('data', '\n')
        } else if (index === 2) {
          channel.emit('data', 'banner')
          channel.emit('data', '\nHOLDER_PROBE_')
          channel.emit('data', 'READY\r\n')
        } else {
          channel.emit('exit', 0)
          channel.emit('close', 0)
        }
      })
      return channel
    })
    const holder = await startSshInstallLockHolder({ conn: okConn, host }, '/tmp/lock', first)
    expect(holder).not.toBeNull()
    holder?.release()

    for (const failOn of [2, 3] as const) {
      const refusedConn = makeMemorySshTransport((_cmd, index) => {
        const { channel, stderr } = makeMemoryChannel()
        setImmediate(() => {
          if (index === 1) {
            channel.emit('data', '\nHOLDER_READY\n')
          } else if (index === 2) {
            if (failOn === 2) {
              stderr.emit('data', 'mux_client_request_session: ')
              stderr.emit('data', 'session request failed')
              channel.emit('exit', 255)
              channel.emit('close', 255)
            } else {
              channel.emit('data', '\nHOLDER_PROBE_READY\n')
            }
          } else {
            if (failOn === 3) {
              stderr.emit('data', 'Session open ')
              stderr.emit('data', 'refused by peer\r\n')
            }
            const code = failOn === 3 ? 255 : 0
            channel.emit('exit', code)
            channel.emit('close', code)
          }
        })
        return channel
      })
      expect(await startSshInstallLockHolder({ conn: refusedConn, host }, '/tmp/lock', first)).toBe(
        null
      )
    }
  })
})

describe('a lock whose owner cannot be stored', () => {
  const emptyRoot = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'orca-lock-owner-'))
    roots.push(root)
    return root
  }

  // No file may grow past 0 bytes: like a full disk, files appear but stay empty.
  it.skipIf(process.platform === 'win32')('is never taken, so the next try is not refused', () => {
    const root = emptyRoot()
    const lock = join(root, '.install-lock')
    const create = tryCreateInstallLockCommand(host, lock, first)
    expect(sh(`trap '' XFSZ; ulimit -f 0; ${create}`)).toEqual({ code: 78, stdout: '' })
    expect(readdirSync(root)).toEqual([])
    expect(sh(tryCreateInstallLockCommand(host, lock, second)).stdout).toBe('OK')
    expect(readdirSync(root)).toEqual(['.install-lock'])
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-second')
  })

  it.skipIf(process.platform === 'win32').each([
    ['gives up the lock it just made', '', { code: 78, stdout: '' }, false],
    [
      "spares another process's lock",
      'printf t-second > "$LOCK/.orca-fence-owner";',
      { code: 0, stdout: 'BUSY' },
      true
    ]
  ])('%s when the owner cannot be moved in', (_what, successor, answer, kept) => {
    const root = emptyRoot()
    const lock = join(root, '.install-lock')
    const command = `mv() { ${successor} return 1; }; ${tryCreateInstallLockCommand(host, lock, first)}`
    expect(sh(command, { ...process.env, LOCK: lock })).toEqual(answer)
    expect(existsSync(lock)).toBe(kept)
  })

  it.skipIf(process.platform === 'win32')(
    'does not name itself on a lock taken over meanwhile',
    () => {
      const lock = join(emptyRoot(), '.install-lock')
      // The process sleeps 21 minutes right after it made the lock.
      const clock = `date() { if [ -e '${lock}' ]; then printf t-second > '${lock}/${OWNER}'; echo 2260; else echo 1000; fi; };`
      expect(sh(`${clock} ${tryCreateInstallLockCommand(host, lock, first)}`).stdout).toBe('BUSY')
      expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-second')
    }
  )

  it.skipIf(process.platform !== 'win32')('leaves no lock behind on a Windows host', () => {
    const root = emptyRoot()
    const windows = getRemoteHostPlatform('win32-x64')
    const create = (fileName: string) => {
      const command = tryCreateInstallLockCommand(windows, join(root, '.install-lock'), {
        fileName,
        token: 't-first'
      })
      return spawnSync(command, { shell: 'cmd.exe', encoding: 'utf8' })
    }
    expect(create('no-such-folder\\owner').status).toBe(78)
    expect(readdirSync(root)).toEqual([])
    expect(create(OWNER).stdout.trim()).toBe('OK')
  })
})

// Ubuntu 26.04's mkdir can tell two processes at once that they made the same folder.
describe.skipIf(process.platform === 'win32')(
  'a mkdir that also succeeds for a second process',
  () => {
    const alsoMadeBy = (file: string): string =>
      `mkdir() { command mkdir "$@" && case "$1" in *${file.split('/')[0]}) printf t-other > "$1/${file.split('/')[1]}";; esac; };`

    it('does not give a new lock two owners', () => {
      const lock = lockOwnedBy('t-gone')
      rmSync(lock, { recursive: true })
      const create = tryCreateInstallLockCommand(host, lock, first)
      expect(sh(`${alsoMadeBy(`.install-lock/${OWNER}`)} ${create}`).stdout).toBe('BUSY')
      expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-other')
      expect(readdirSync(join(lock, '..'))).toEqual(['.install-lock'])
    })

    it.each([
      ['a second takeover leaves the stale lock to the first', '.steal.0/.holder', 't-first'],
      ['a takeover leaves the new lock to whoever named it', `.install-lock/${OWNER}`, 't-other']
    ])('%s', (_what, file, owner) => {
      const lock = lockOwnedBy('t-first')
      const steal = posixStealInstallLockCommand(host, lock, -1, second)
      expect(sh(`${alsoMadeBy(file)} ${steal}`).stdout).toBe('BUSY')
      expect(readFileSync(join(lock, OWNER), 'utf8')).toBe(owner)
    })
  }
)
