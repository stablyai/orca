import { getEventListeners, once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  realpathSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as ProcessHost from '@orca/process-host'
import { spawnProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const spawnHook: {
  onChild?: (child: { stdout: { destroy: (err: Error) => void } | null }) => void
} = vi.hoisted(() => ({}))

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    spawnProcess: (...args: Parameters<typeof actual.spawnProcess>) => {
      const child = actual.spawnProcess(...args)
      spawnHook.onChild?.(child)
      return child
    }
  }
})

import {
  holdThreadLockFolders,
  startCodexThreadLockProbe,
  sweepCodexThreadLockFolder
} from './codex-thread-writer-locks'

const MINE = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
const OTHER = '0199a1b3-c3d4-7e5f-8a9b-0c1d2e3f4a5b'

let locks: string

beforeEach(() => {
  locks = join(mkdtempSync(join(tmpdir(), 'orca-writer-locks-')), 'thread-writer-locks')
  mkdirSync(locks)
})

afterEach(() => {
  spawnHook.onChild = undefined
  rmSync(join(locks, '..'), { recursive: true, force: true })
})

describe('holdThreadLockFolders', () => {
  it('retracts an unconfirmed history link on EOF while keeping the committed one', async () => {
    const account = join(locks, '..', 'account with spaces')
    mkdirSync(account)
    const hold = await startCodexThreadLockProbe([locks], true, [], undefined, [], {
      history: { accountHome: account, storeHome: locks }
    })
    if (hold?.answer !== 'ready') {
      throw new Error('Writer coordination unavailable')
    }
    try {
      for (const name of ['sessions', 'archived_sessions']) {
        mkdirSync(join(locks, name))
        if (hold.stagePath) {
          symlinkSync(join(locks, name), hold.stagePath, 'junction')
        }
        await hold.historyLink('publish', name)
        expect(realpathSync(join(account, name))).toBe(realpathSync(join(locks, name)))
      }
      await hold.historyLink('commit', 'sessions')
    } finally {
      await hold.release()
    }
    expect(realpathSync(join(account, 'sessions'))).toBe(realpathSync(join(locks, 'sessions')))
    expect(existsSync(join(account, 'archived_sessions'))).toBe(false)
  })

  it('sweeps only the named threads, leaving every other stale lock untried', async () => {
    for (const id of [MINE, OTHER]) {
      writeFileSync(join(locks, `${id}.lock`), '')
    }

    const hold = await holdThreadLockFolders([locks], undefined, [MINE])
    expect(hold).not.toBeNull()
    await hold?.release()

    expect(existsSync(join(locks, `${MINE}.lock`))).toBe(false)
    expect(existsSync(join(locks, `${OTHER}.lock`))).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'reaches the named threads without listing the folder',
    async () => {
      writeFileSync(join(locks, `${MINE}.lock`), '')
      writeFileSync(join(locks, '.coordination.lock'), '')
      // Searchable but not listable: only locks looked up by name can be reached.
      chmodSync(locks, 0o300)
      try {
        const hold = await holdThreadLockFolders([locks], undefined, [MINE])
        expect(hold).not.toBeNull()
        await hold?.release()
      } finally {
        chmodSync(locks, 0o700)
      }

      expect(existsSync(join(locks, `${MINE}.lock`))).toBe(false)
    }
  )
})

describe('sweepCodexThreadLockFolder', () => {
  it.runIf(process.platform === 'win32')(
    'waits for a native writer and leaves other threads alone',
    async () => {
      const heldPath = join(locks, `${MINE}.lock`)
      const unrelatedPath = join(locks, `${OTHER}.lock`)
      writeFileSync(unrelatedPath, '')
      const probe = (mode: 'check' | 'wait') =>
        startCodexThreadLockProbe([locks], false, [], undefined, [MINE], {
          windowsWriterProbe: mode
        })
      await expect(probe('check')).resolves.toEqual({ answer: 'idle' })
      const writer = spawnProcess({
        program: windowsPowerShellPath(),
        args: [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$f = [IO.File]::Open($env:ORCA_QA_LOCK, 'OpenOrCreate', 'ReadWrite', 'ReadWrite, Delete'); $f.Lock(0, 1); [Console]::WriteLine('held'); [void][Console]::ReadLine(); $f.Dispose()"
        ],
        env: { ...process.env, ORCA_QA_LOCK: heldPath },
        stdio: 'pipe'
      })
      const closed = once(writer, 'close')
      try {
        const firstOutput = await Promise.race([once(writer.stdout, 'data'), closed])
        expect(String(firstOutput[0]).trim()).toBe('held')
        await expect(probe('check')).resolves.toEqual({ answer: 'held' })
        await expect(probe('wait')).resolves.toBeNull()
        expect(existsSync(heldPath)).toBe(true)

        // Release only once the second probe has started.
        spawnHook.onChild = () => writer.stdin.end('\n')
        await expect(probe('wait')).resolves.toEqual({ answer: 'idle' })
        expect(existsSync(heldPath)).toBe(false)
        expect(existsSync(unrelatedPath)).toBe(true)
      } finally {
        if (writer.exitCode === null) {
          writer.kill()
        }
        await closed
      }
    },
    25_000
  )

  it('removes the abort listener when reading from the helper stdout stream rejects', async () => {
    const controller = new AbortController()
    spawnHook.onChild = (child) => {
      queueMicrotask(() => child.stdout?.destroy(new Error('stdout failed')))
    }

    await expect(
      sweepCodexThreadLockFolder(locks, [MINE], { signal: controller.signal })
    ).rejects.toThrow('stdout failed')
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('sweeps >200 named candidate locks via stdin without listing the folder or touching unrelated locks', async () => {
    const candidateIds = Array.from(
      { length: 250 },
      (_, i) => `0199a1b2-c3d4-7e5f-8a9b-${(i + 1).toString(16).padStart(12, '0')}`
    )
    const unrelatedIds = Array.from(
      { length: 50 },
      (_, i) => `0199a1b2-c3d4-7e5f-9999-${(i + 1).toString(16).padStart(12, '0')}`
    )
    for (const id of [...candidateIds, ...unrelatedIds]) {
      writeFileSync(join(locks, `${id}.lock`), '')
    }
    writeFileSync(join(locks, '.coordination.lock'), '')

    // On POSIX, 0o300 is searchable but not listable, proving opendir/readdir is never called.
    if (process.platform !== 'win32') {
      chmodSync(locks, 0o300)
    }
    try {
      const outcome = await sweepCodexThreadLockFolder(locks, candidateIds)
      expect(outcome).toBe('swept')
    } finally {
      if (process.platform !== 'win32') {
        chmodSync(locks, 0o700)
      }
    }

    expect(candidateIds.filter((id) => existsSync(join(locks, `${id}.lock`)))).toEqual([])
    expect(unrelatedIds.filter((id) => existsSync(join(locks, `${id}.lock`)))).toHaveLength(50)
  })
})
