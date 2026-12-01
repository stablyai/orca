import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { holdThreadLockFolders, sweepStaleThreadLocks } from './codex-thread-writer-locks'

const MINE = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
const OTHER = '0199a1b3-c3d4-7e5f-8a9b-0c1d2e3f4a5b'

let locks: string

beforeEach(() => {
  locks = join(mkdtempSync(join(tmpdir(), 'orca-writer-locks-')), 'thread-writer-locks')
  mkdirSync(locks)
})

afterEach(() => {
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

  it('aborts sweepStaleThreadLocks immediately when signal is aborted', async () => {
    writeFileSync(join(locks, `${MINE}.lock`), '')
    const controller = new AbortController()
    controller.abort()

    await expect(sweepStaleThreadLocks(locks, [MINE], controller.signal)).rejects.toThrow()
    expect(existsSync(join(locks, `${MINE}.lock`))).toBe(true)
  })
})
