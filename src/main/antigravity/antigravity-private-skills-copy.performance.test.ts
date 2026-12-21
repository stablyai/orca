// Perf contract: private user-skill staging bounds source enumeration, rejected-file opens,
// unified 256-op destination cleanup/draining, live handles, and concurrent same-home syncs (#76309).
import * as fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'
import * as dm from './antigravity-private-skills-dest'

// [opendir, dirReads, readdir, fileOpens, unlink, rm, writeFile, rename, liveHandles, peakHandles]
const c = vi.hoisted(() => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])

vi.mock('node:fs/promises', async (importOriginal) => {
  const a = await importOriginal<typeof FsPromises>()
  const dirFlag = fs.constants.O_DIRECTORY ?? 0
  const track = <T extends { close: () => Promise<void> }>(h: T): T => {
    let open = ((c[8] += 1), (c[9] = Math.max(c[9], c[8])), true)
    const cl = h.close.bind(h)
    return ((h.close = () => (open && ((open = false), (c[8] -= 1)), cl())), h)
  }
  return {
    ...a,
    opendir: async (...x: Parameters<typeof a.opendir>) => {
      const h = track(((c[0] += 1), await a.opendir(...x)))
      const rd = h.read.bind(h)
      vi.spyOn(h, 'read').mockImplementation(() => ((c[1] += 1), rd()))
      return h
    },
    open: async (...x: Parameters<typeof a.open>) => (
      typeof x[1] === 'number' && dirFlag !== 0 && (x[1] & dirFlag) !== 0 ? 0 : (c[3] += 1),
      track(await a.open(...x))
    ),
    readdir: (...x: Parameters<typeof a.readdir>) => ((c[2] += 1), a.readdir(...x)),
    unlink: (...x: Parameters<typeof a.unlink>) => ((c[4] += 1), a.unlink(...x)),
    rm: (...x: Parameters<typeof a.rm>) => ((c[5] += 1), a.rm(...x)),
    writeFile: (...x: Parameters<typeof a.writeFile>) => ((c[6] += 1), a.writeFile(...x)),
    rename: (...x: Parameters<typeof a.rename>) => ((c[7] += 1), a.rename(...x))
  }
})

const FOLDERS = [[['skills'], ['skills']]] as const
const roots: string[] = []
const { readdirSync: ls, mkdirSync: mk, writeFileSync: wf } = fs
const sync = (d: string, s: string) => copyAntigravityUserSkills(d, s, FOLDERS)
const run = (d: string, s: string) => (c.fill(0), sync(d, s))
const qList = (d: string) => ls(d).filter((n) => n.includes('.quarantine.'))
const rem = (d: string) =>
  qList(d).reduce((s, q) => s + ls(join(d, q)).length + 1, ls(join(d, 'skills')).length)
const pair = () => {
  const r = fs.mkdtempSync(join(tmpdir(), 'orca-agy-skills-perf-'))
  roots.push(r)
  mk(join(r, 'dest'), { recursive: true })
  mk(join(r, 'source/skills'), { recursive: true })
  return { dest: join(r, 'dest'), source: join(r, 'source') }
}
const seed = (d: string, n: number, p: string, b: string | Buffer) => {
  mk(d, { recursive: true })
  for (let i = 0; i < n; i += 1) {
    wf(join(d, `${p}-${String(i).padStart(4, '0')}.md`), b)
  }
}

beforeEach(() => c.fill(0))
afterEach(() => roots.splice(0).forEach((r) => fs.rmSync(r, { recursive: true, force: true })))

describe('copyAntigravityUserSkills operation-count bounds (N vs 10N)', () => {
  it('bounds wide valid, unchanged (incl. 0-byte), and oversized trees at 100 vs 1,000', async () => {
    const big = Buffer.alloc(256 * 1024 + 1, 0x61)
    const exp = (d: string, s: string, v: readonly number[]) =>
      run(d, s).then(() => expect(c.slice(0, 8)).toEqual([...v]))
    for (const [n, cold, warm] of [
      [100, [3, 104, 0, 100, 0, 0, 100, 100], [3, 204, 0, 200, 0, 0, 0, 0]],
      [1000, [2, 259, 0, 256, 0, 0, 256, 256], [2, 259, 0, 512, 0, 0, 0, 0]]
    ] as const) {
      const [a, b] = [pair(), pair()]
      seed(join(a.source, 'skills'), n, 'f', 'a')
      await exp(a.dest, a.source, cold)
      await exp(a.dest, a.source, warm)
      seed(join(b.source, 'skills'), n, 'big', big)
      await exp(b.dest, b.source, [...cold.slice(0, 6), 0, 0])
    }
    const z = pair()
    wf(join(z.source, 'skills/empty.md'), '')
    await sync(z.dest, z.source)
    await run(z.dest, z.source)
    expect([c[3], c[6], c[7], c[8]]).toEqual([1, 0, 0, 0])
  })

  it('bounds stale pruning, quarantine cap, and bounded monotonic reclamation', async () => {
    const [s100, { dest, source }] = [pair(), pair()]
    seed(join(s100.dest, 'skills'), 100, 'stale', 's')
    await run(s100.dest, s100.source)
    expect(c.slice(0, 8)).toEqual([3, 104, 0, 0, 100, 0, 0, 0])
    const [CAP, QCAP] = [dm.MAX_DEST_OPS, dm.MAX_QUARANTINE_SIBLINGS]
    const ok = () =>
      expect([c[2], c[5], c[8], c[4] <= CAP && qList(dest).length <= QCAP]).toEqual([0, 0, 0, true])
    seed(join(dest, 'skills'), 1000, 'stale', 's')
    await run(dest, source)
    expect(c.slice(0, 8)).toEqual([3, 132, 0, 0, 128, 0, 0, 1])
    for (let r = 0; r < 9; r += 1) {
      seed(join(dest, 'skills'), 1000, 'stale', 's')
      await (r === 0 ? run(dest, source) : expect(run(dest, source)).rejects.toThrow())
      ok()
    }
    for (let step = 0, left = rem(dest); step < 30 && left > 0; step += 1) {
      await run(dest, source).catch(() => undefined)
      ok()
      const next = rem(dest)
      expect(next).toBeLessThan(left)
      left = next
    }
    expect([rem(dest), qList(dest), ls(join(dest, 'skills'))]).toEqual([0, [], []])
  })

  it('enforces unified 256-op budget on mixed-type swaps, 256+1000 stale, and deep trees', async () => {
    const [mix, sh] = [pair(), pair()]
    seed(join(mix.dest, 'skills/a'), 256, 'f', 'old')
    for (let i = 0; i < 255; i += 1) {
      wf(join(mix.dest, `skills/b${i}`), 'old')
      mk(join(mix.source, `skills/b${i}`), { recursive: true })
    }
    wf(join(mix.source, 'skills/a'), 'new')
    wf(join(mix.source, 'skills/b0/file'), 'x')
    await expect(run(mix.dest, mix.source)).rejects.toThrow()
    expect([c[2], c[5], c[8], c[4] <= dm.MAX_DEST_OPS]).toEqual([0, 0, 0, true])
    seed(join(sh.source, 'skills'), 256, 'v', 'ok')
    seed(join(sh.dest, 'skills'), 1000, 's', 'old')
    await run(sh.dest, sh.source)
    expect(c[4]).toBeLessThanOrEqual(dm.MAX_DEST_OPS)
    await run(sh.dest, sh.source)
    expect([c[1], c[4], c[6], c[7], c[8]]).toEqual([514, 0, 0, 0, 0])
    for (const depth of process.platform === 'win32' ? [33] : [33, 260]) {
      for (const sub of ['skills', `.skills.quarantine.d${depth}`]) {
        const d = pair()
        const leaf = join(d.dest, sub, ...Array.from({ length: depth }, () => 'x'))
        mk(leaf, { recursive: true })
        wf(join(leaf, 'old'), 'stale')
        await (depth === 33
          ? run(d.dest, d.source).then(() => expect(rem(d.dest)).toBe(0))
          : expect(run(d.dest, d.source)).rejects.toThrow(/Unreclaimable deep/))
        expect([c[8], c[9] <= 3]).toEqual([0, true])
      }
    }
  })

  it('coalesces 10 vs 100 concurrent same-home syncs into at most 2 scans', async () => {
    for (const n of [10, 100]) {
      const { dest, source } = pair()
      seed(join(source, 'skills'), 10, 's', 'ok')
      await sync(dest, source)
      c.fill(0)
      await Promise.all(Array.from({ length: n }, () => sync(dest, source)))
      expect([...c.slice(0, 8), c[8]], `concurrency ${n}`).toEqual([6, 48, 0, 40, 0, 0, 0, 0, 0])
    }
  })
})
