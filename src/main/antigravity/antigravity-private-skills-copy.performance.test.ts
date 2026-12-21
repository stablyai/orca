// Perf contract: private user-skill staging bounds source enumeration, rejected-file opens,
// destination pruning/quarantine, and concurrent same-home syncs (#76309).
import { constants, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'

// [opendir, dirReads, readdir, fileOpens, unlink, rm, writeFile, rename]
const c = vi.hoisted(() => [0, 0, 0, 0, 0, 0, 0, 0])

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const dirFlag = constants.O_DIRECTORY ?? 0
  return {
    ...actual,
    opendir: async (...args: Parameters<typeof actual.opendir>) => {
      c[0] += 1
      const handle = await actual.opendir(...args)
      const orig = handle.read.bind(handle)
      vi.spyOn(handle, 'read').mockImplementation(() => {
        c[1] += 1
        return orig()
      })
      return handle
    },
    readdir: (...args: Parameters<typeof actual.readdir>) => ((c[2] += 1), actual.readdir(...args)),
    open: (...args: Parameters<typeof actual.open>) => {
      const flags = args[1]
      if (!(typeof flags === 'number' && dirFlag !== 0 && (flags & dirFlag) !== 0)) {
        c[3] += 1
      }
      return actual.open(...args)
    },
    unlink: (...args: Parameters<typeof actual.unlink>) => ((c[4] += 1), actual.unlink(...args)),
    rm: (...args: Parameters<typeof actual.rm>) => ((c[5] += 1), actual.rm(...args)),
    writeFile: (...args: Parameters<typeof actual.writeFile>) => (
      (c[6] += 1),
      actual.writeFile(...args)
    ),
    rename: (...args: Parameters<typeof actual.rename>) => ((c[7] += 1), actual.rename(...args))
  }
})

const FOLDERS = [[['skills'], ['skills']]] as const
const roots: string[] = []
const reset = () => c.fill(0)

function makePair() {
  const root = mkdtempSync(join(tmpdir(), 'orca-agy-skills-perf-'))
  roots.push(root)
  const dest = join(root, 'dest')
  const source = join(root, 'source')
  mkdirSync(dest, { recursive: true })
  mkdirSync(join(source, 'skills'), { recursive: true })
  return { dest, source }
}

function seedFiles(dir: string, count: number, prefix: string, body: string | Buffer) {
  mkdirSync(dir, { recursive: true })
  for (let i = 0; i < count; i += 1) {
    writeFileSync(join(dir, `${prefix}-${String(i).padStart(4, '0')}.md`), body)
  }
}

beforeEach(reset)
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('copyAntigravityUserSkills operation-count bounds (N vs 10N)', () => {
  it('bounds wide valid trees and unchanged repeats at 100 vs 1,000 files', async () => {
    for (const [size, cold, warm] of [
      [100, [2, 102, 0, 100, 0, 0, 100, 100], [2, 202, 0, 200, 0, 0, 0, 0]],
      [1000, [1, 257, 0, 256, 0, 0, 256, 256], [1, 257, 0, 512, 0, 0, 0, 0]]
    ] as const) {
      const { dest, source } = makePair()
      seedFiles(join(source, 'skills'), size, 'f', 'a')
      reset()
      await copyAntigravityUserSkills(dest, source, FOLDERS)
      expect([...c], `cold ${size}`).toEqual([...cold])
      reset()
      await copyAntigravityUserSkills(dest, source, FOLDERS)
      expect([...c], `warm ${size}`).toEqual([...warm])
    }
  })

  it('bounds wide oversized/rejected trees at 100 vs 1,000 files (zero copies)', async () => {
    const oversized = Buffer.alloc(256 * 1024 + 1, 0x61)
    for (const [size, expected] of [
      [100, [2, 102, 0, 100, 0, 0, 0, 0]],
      [1000, [1, 257, 0, 256, 0, 0, 0, 0]]
    ] as const) {
      const { dest, source } = makePair()
      seedFiles(join(source, 'skills'), size, 'big', oversized)
      reset()
      await copyAntigravityUserSkills(dest, source, FOLDERS)
      expect([...c], `oversized ${size}`).toEqual([...expected])
    }
  })

  it('bounds wide stale destination pruning at 100 vs 1,000 files without recursive rm', async () => {
    for (const [size, expected] of [
      [100, [2, 102, 0, 0, 100, 0, 0, 0]],
      [1000, [2, 258, 0, 0, 256, 0, 0, 1]]
    ] as const) {
      const { dest, source } = makePair()
      seedFiles(join(dest, 'skills'), size, 'stale', 's')
      reset()
      await copyAntigravityUserSkills(dest, source, FOLDERS)
      expect([...c], `stale ${size}`).toEqual([...expected])
    }
  })

  it('coalesces 10 vs 100 concurrent same-home syncs into at most 2 scans', async () => {
    for (const concurrency of [10, 100]) {
      const { dest, source } = makePair()
      seedFiles(join(source, 'skills'), 10, 's', 'ok')
      await copyAntigravityUserSkills(dest, source, FOLDERS)
      reset()
      await Promise.all(
        Array.from({ length: concurrency }, () => copyAntigravityUserSkills(dest, source, FOLDERS))
      )
      expect([...c], `concurrency ${concurrency}`).toEqual([4, 44, 0, 40, 0, 0, 0, 0])
    }
  })
})
