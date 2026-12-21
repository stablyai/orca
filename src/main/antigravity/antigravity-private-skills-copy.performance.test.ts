// Perf contract: private user-skill staging bounds source enumeration, rejected-file opens,
// destination pruning/quarantine retention/draining, and concurrent same-home syncs (#76309).
import * as fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'
import * as destMod from './antigravity-private-skills-dest'

// [opendir, dirReads, readdir, fileOpens, unlink, rm, writeFile, rename]
const c = vi.hoisted(() => [0, 0, 0, 0, 0, 0, 0, 0])

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const dirFlag = fs.constants.O_DIRECTORY ?? 0
  return {
    ...actual,
    opendir: async (...a: Parameters<typeof actual.opendir>) => {
      c[0] += 1
      const h = await actual.opendir(...a)
      const orig = h.read.bind(h)
      vi.spyOn(h, 'read').mockImplementation(() => ((c[1] += 1), orig()))
      return h
    },
    open: (...a: Parameters<typeof actual.open>) => {
      if (!(typeof a[1] === 'number' && dirFlag !== 0 && (a[1] & dirFlag) !== 0)) {
        c[3] += 1
      }
      return actual.open(...a)
    },
    readdir: (...a: Parameters<typeof actual.readdir>) => ((c[2] += 1), actual.readdir(...a)),
    unlink: (...a: Parameters<typeof actual.unlink>) => ((c[4] += 1), actual.unlink(...a)),
    rm: (...a: Parameters<typeof actual.rm>) => ((c[5] += 1), actual.rm(...a)),
    writeFile: (...a: Parameters<typeof actual.writeFile>) => ((c[6] += 1), actual.writeFile(...a)),
    rename: (...a: Parameters<typeof actual.rename>) => ((c[7] += 1), actual.rename(...a))
  }
})

const FOLDERS = [[['skills'], ['skills']]] as const
const roots: string[] = []
const sync = (d: string, s: string) => copyAntigravityUserSkills(d, s, FOLDERS)
const qList = (d: string) => fs.readdirSync(d).filter((n) => n.includes('.quarantine.'))
const makePair = () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'orca-agy-skills-perf-'))
  roots.push(root)
  const [dest, source] = [join(root, 'dest'), join(root, 'source')]
  fs.mkdirSync(dest, { recursive: true })
  fs.mkdirSync(join(source, 'skills'), { recursive: true })
  return { dest, source }
}
const seed = (dir: string, n: number, prefix: string, body: string | Buffer) => {
  fs.mkdirSync(dir, { recursive: true })
  for (let i = 0; i < n; i += 1) {
    fs.writeFileSync(join(dir, `${prefix}-${String(i).padStart(4, '0')}.md`), body)
  }
}

beforeEach(() => c.fill(0))
afterEach(() => roots.splice(0).forEach((r) => fs.rmSync(r, { recursive: true, force: true })))

describe('copyAntigravityUserSkills operation-count bounds (N vs 10N)', () => {
  it('bounds wide valid, unchanged, and oversized trees at 100 vs 1,000 files', async () => {
    const big = Buffer.alloc(256 * 1024 + 1, 0x61)
    const rows = [
      { n: 100, cold: [3, 104, 0, 100, 0, 0, 100, 100], warm: [3, 204, 0, 200, 0, 0, 0, 0] },
      { n: 1000, cold: [2, 259, 0, 256, 0, 0, 256, 256], warm: [2, 259, 0, 512, 0, 0, 0, 0] }
    ]
    for (const { n, cold, warm } of rows) {
      const [a, b] = [makePair(), makePair()]
      seed(join(a.source, 'skills'), n, 'f', 'a')
      c.fill(0)
      await sync(a.dest, a.source)
      expect([...c], `cold ${n}`).toEqual(cold)
      c.fill(0)
      await sync(a.dest, a.source)
      expect([...c], `warm ${n}`).toEqual(warm)
      seed(join(b.source, 'skills'), n, 'big', big)
      c.fill(0)
      await sync(b.dest, b.source)
      expect([...c], `oversized ${n}`).toEqual([...cold.slice(0, 6), 0, 0])
    }
  })

  it('bounds stale pruning, quarantine cap, and incremental reclamation without rm/readdir', async () => {
    for (const [size, expected] of [
      [100, [3, 104, 0, 0, 100, 0, 0, 0]],
      [1000, [3, 260, 0, 0, 256, 0, 0, 1]]
    ] as const) {
      const { dest, source } = makePair()
      seed(join(dest, 'skills'), size, 'stale', 's')
      c.fill(0)
      await sync(dest, source)
      expect([...c], `stale ${size}`).toEqual([...expected])
      if (size === 1000) {
        const check = () => {
          expect([c[2], c[5]]).toEqual([0, 0])
          expect(c[4]).toBeLessThanOrEqual(destMod.MAX_DEST_CLEANUP_ENTRIES)
          expect(qList(dest).length).toBeLessThanOrEqual(destMod.MAX_QUARANTINE_SIBLINGS)
        }
        for (let r = 0; r < 9; r += 1) {
          seed(join(dest, 'skills'), 1000, 'stale', 's')
          c.fill(0)
          await (r === 0 ? sync(dest, source) : expect(sync(dest, source)).rejects.toThrow())
          check()
        }
        while (qList(dest).length + fs.readdirSync(join(dest, 'skills')).length > 0) {
          c.fill(0)
          await sync(dest, source).catch(() => undefined)
          check()
        }
      }
    }
  })

  it('coalesces 10 vs 100 concurrent same-home syncs into at most 2 scans', async () => {
    for (const n of [10, 100]) {
      const { dest, source } = makePair()
      seed(join(source, 'skills'), 10, 's', 'ok')
      await sync(dest, source)
      c.fill(0)
      await Promise.all(Array.from({ length: n }, () => sync(dest, source)))
      expect([...c], `concurrency ${n}`).toEqual([6, 48, 0, 40, 0, 0, 0, 0])
    }
  })
})
