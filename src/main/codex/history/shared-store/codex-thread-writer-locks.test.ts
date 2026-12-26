import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

import { holdThreadLockFolders, startCodexThreadLockProbe } from './codex-thread-writer-locks'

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
})
