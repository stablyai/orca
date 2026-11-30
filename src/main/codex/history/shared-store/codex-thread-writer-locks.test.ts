import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { holdThreadLockFolders } from './codex-thread-writer-locks'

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
})
