// Run the holder, fence, probe and steal scripts in /bin/sh against a real kernel lock.
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { posixStealInstallLockCommand } from './remote-install-lock-commands'
import { removeOwnedInstallLockCommand } from './remote-install-lock-owner-commands'
import {
  INSTALL_LOCK_HOLDER_FILENAME,
  installLockFenceStatement,
  installLockHolderCommand,
  installLockHolderExitedProbeCommand,
  installLockHolderUnmarkCommand,
  installLockReleaseGate,
  posixHolderStealParts,
  parseInstallLockHolderExit
} from './remote-install-lock-holder-commands'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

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

  it('never marks the lock when the desktop closes stdin before answering', async () => {
    const lock = lockOwnedBy('t-first')
    const holder = start(installLockHolderCommand(lock, first))
    expect(await line(holder, 'HOLDER_READY')).toBe(true)
    holder.stdin.end()
    await exited(holder)
    expect(readFileSync(join(lock, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe('')
    expect(probe(lock)).toBe('')
  })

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

  it('leaves a live flock-backed lock to the age rules for a contender without proof', async () => {
    const lock = lockOwnedBy('t-first')
    const holder = await holdLock(lock)
    holder.stdin.end()
    await exited(holder)
    // An older build sees only a fresh lock directory.
    expect(stealAs(lock, null)).toBe('BUSY')
  })

  it('still takes a running holder lock by age, so a frozen window cannot block others', async () => {
    const lock = lockOwnedBy('t-first')
    await holdLock(lock)
    // -1 makes the lock stale by age.
    expect(stealAs(lock, null, -1)).toBe('OK')
    expect(readFileSync(join(lock, OWNER), 'utf8')).toBe('t-second')
    expect(sh(`${installLockFenceStatement(lock, first)} echo RAN`).code).toBe(75)
  })

  it('clears the mark an unconfirmed holder left once it exits', async () => {
    const lock = lockOwnedBy('t-first')
    const holder = await holdLock(lock)
    // Started before the holder sees EOF, so the unmark has to wait for it to exit.
    const unmark = start(installLockHolderUnmarkCommand(lock, first))
    holder.stdin.end()
    expect(await exited(unmark)).toBe(0)
    expect(readFileSync(join(lock, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe('')
    expect(probe(lock)).toBe('')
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

    // The gate's real flock wait gives up only after about 10 seconds of wall-clock time.
    it('fails the gated removal and keeps the lock while a fenced command outlives the wait', async ({
      onTestFinished
    }) => {
      const { localLockOwnedBy, localStart, localHoldLock, cleanup } =
        createIsolatedScope(onTestFinished)
      try {
        const lock = localLockOwnedBy('t-first')
        const holder = await localHoldLock(lock)
        const straggler = localStart(
          `${installLockFenceStatement(lock, first)} echo STARTED; sleep 30`
        )
        expect(await line(straggler, 'STARTED')).toBe(true)
        holder.stdin.end()
        const removal = localStart(
          `${installLockReleaseGate(lock, first)} ${removeOwnedInstallLockCommand(host, lock, first)}`
        )
        expect(await exited(removal)).toBe(1)
        expect(existsSync(lock)).toBe(true)
      } finally {
        cleanup()
      }
    }, 30_000)

    // The unmark kills only after its real flock wait of about 10 seconds. It finds the holder
    // through /proc, so only Linux kills it.
    it.skipIf(process.platform !== 'linux')(
      'kills a holder that outlives the unmark wait, so it can never mark the lock late',
      async ({ onTestFinished }) => {
        const { localLockOwnedBy, localStart, cleanup } = createIsolatedScope(onTestFinished)
        try {
          const lock = localLockOwnedBy('t-first')
          const holder = localStart(installLockHolderCommand(lock, first))
          expect(await line(holder, 'HOLDER_READY')).toBe(true)
          // Its stdin stays open, so only the kill can end it.
          holder.stdin.write('mark\n')
          expect(await line(holder, 'HOLDER_HELD')).toBe(true)
          const unmark = localStart(installLockHolderUnmarkCommand(lock, first))
          expect(await exited(unmark)).toBe(0)
          expect(await exited(holder)).toBeNull()
          expect(readFileSync(join(lock, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe('')
          expect(probe(lock)).toBe('')
        } finally {
          cleanup()
        }
      },
      30_000
    )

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

  it('degrades to an unbacked lock where flock is missing', async () => {
    const lock = lockOwnedBy('t-first')
    const bin = join(lock, '..', 'bin')
    mkdirSync(bin)
    const cat = sh('command -v cat').stdout
    symlinkSync(cat, join(bin, 'cat'))
    const holder = start(installLockHolderCommand(lock, first), { PATH: bin })
    expect(await line(holder, 'HOLDER_READY')).toBe(false)
    expect(await exited(holder)).toBe(0)
  })
})

describe('lock fd opens', () => {
  // macOS's /bin/sh (bash 3.2) spins at 100% CPU forever at the next `exit` after `command exec N<file`,
  // and the spinning shell outlives its parent. A plain `exec` only dups an fd a brace group opened,
  // because a failed redirection on `exec` itself exits a POSIX shell before the caller's fallback.
  it('never opens a lock fd with `command exec`, and `exec` only dups an open fd', () => {
    const lock = '/tmp/orca-lock-holder-x/.install-lock'
    const steal = posixHolderStealParts(lock, first, { dirKey: '1:2', token: 't-first' })
    for (const command of [
      installLockFenceStatement(lock, first),
      installLockReleaseGate(lock, first),
      installLockHolderCommand(lock, first),
      installLockHolderUnmarkCommand(lock, first),
      steal.claimCheck
    ]) {
      expect(command).not.toContain('command exec')
      expect(command).toMatch(/\{ exec \d[<>]&\d; \} 2>\/dev\/null \d(<|>>)/u)
      expect(command).not.toMatch(/(^|[^(] )exec \d(<|>>)[^&]/u)
    }
  })

  // The holder resolves through /proc/self/fd/2, so it opens only where stderr is open: a probe of
  // the open in a quiet subshell passes, and a later `exec` of the same path, with this shell's
  // stderr closed, fails and exits dash or bash --posix with a generic status. The brace group
  // silences stderr before its own open, so there the path resolves to /dev/null and opens: the 75
  // comes from the owner check, and the open fallback is held by the missing-holder case below.
  const posixShells = [['dash'], ['bash', '--posix'], ['busybox', 'sh']].filter(
    ([shell]) => spawnSync('/bin/sh', ['-c', `command -v ${shell}`]).status === 0
  )
  it.runIf(hasFlock && existsSync('/proc/self/fd/2') && posixShells.length > 0)(
    'gives a displaced fence 75 where a quiet probe of the holder passes and a later exec would fail',
    () => {
      const lock = lockOwnedBy(second.token)
      symlinkSync('/proc/self/fd/2', join(lock, INSTALL_LOCK_HOLDER_FILENAME))
      for (const [shell, ...args] of posixShells) {
        const fenced = `${installLockFenceStatement(lock, first)} echo RAN`
        const result = spawnSync(shell, [...args, '-c', `exec 2>&-; ${fenced}`], {
          encoding: 'utf8'
        })
        expect({ shell, code: result.status, stdout: result.stdout.trim() }).toEqual({
          shell,
          code: 75,
          stdout: ''
        })
      }
    }
  )

  // The owner matches, so only the failed open of the missing holder can give the 75.
  it.runIf(hasFlock && posixShells.length > 0)(
    'gives the fence 75 and runs nothing when the holder file cannot be opened',
    () => {
      const lock = lockOwnedBy(first.token)
      for (const [shell, ...args] of posixShells) {
        const fenced = `${installLockFenceStatement(lock, first)} echo RAN`
        const result = spawnSync(shell, [...args, '-c', fenced], { encoding: 'utf8' })
        expect({ shell, code: result.status, stdout: result.stdout.trim() }).toEqual({
          shell,
          code: 75,
          stdout: ''
        })
      }
    }
  )
})
