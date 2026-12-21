// Perf contract: private user-skill staging bounds source enumeration, rejected-file opens,
// active/drain destination budgets, O(1) quarantine slots, live handles, and coalesced syncs (#76309).
import * as fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'
import * as dm from './antigravity-private-skills-dest'

// [opendir, dirReads, readdir, fileOpens, unlink, rm, writeFile, rename, liveHandles, peakHandles]
const c = vi.hoisted(() => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
const dirs = vi.hoisted<string[]>(() => [])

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
      const h = track(((c[0] += 1), dirs.push(String(x[0])), await a.opendir(...x)))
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
const { readdirSync: ls, writeFileSync: wf } = fs
const mk = (p: string) => fs.mkdirSync(p, { recursive: true })
const sync = (d: string, s: string) => copyAntigravityUserSkills(d, s, FOLDERS)
const reset = () => (c.fill(0), (dirs.length = 0))
const run = (d: string, s: string) => (reset(), sync(d, s))
const qList = (d: string) => ls(d).filter((n) => n.includes('.quarantine.'))
const rem = (d: string) =>
  qList(d).reduce((s, q) => s + ls(join(d, q)).length + 1, ls(join(d, 'skills')).length)
const pair = () => {
  const r = fs.mkdtempSync(join(tmpdir(), 'orca-agy-skills-perf-'))
  roots.push(r)
  mk(join(r, 'dest'))
  mk(join(r, 'source/skills'))
  return { dest: join(r, 'dest'), source: join(r, 'source') }
}
const seed = (d: string, n: number, p: string, b: string | Buffer) => {
  mk(d)
  for (let i = 0; i < n; i += 1) {
    wf(join(d, `${p}-${String(i).padStart(4, '0')}.md`), b)
  }
}

beforeEach(reset)
afterEach(() => roots.splice(0).forEach((r) => fs.rmSync(r, { recursive: true, force: true })))

describe('copyAntigravityUserSkills operation-count bounds (N vs 10N)', () => {
  it('bounds wide valid, unchanged (incl. 0-byte), and oversized trees at 100 vs 1,000', async () => {
    const big = Buffer.alloc(256 * 1024 + 1, 0x61)
    const exp = (d: string, s: string, v: readonly number[]) =>
      run(d, s).then(() => expect(c.slice(0, 8)).toEqual([...v]))
    for (const [n, cold, warm] of [
      [100, [2, 102, 0, 100, 0, 0, 100, 100], [2, 202, 0, 200, 0, 0, 0, 0]],
      [1000, [1, 257, 0, 256, 0, 0, 256, 256], [1, 257, 0, 512, 0, 0, 0, 0]]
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

  it('bounds stale pruning, skips parent opendir with 255 siblings, and reclaims to 0', async () => {
    const [s100, { dest, source }] = [pair(), pair()]
    seed(join(s100.dest, 'skills'), 100, 'stale', 's')
    await run(s100.dest, s100.source)
    expect(c.slice(0, 8)).toEqual([2, 102, 0, 0, 100, 0, 0, 0])
    const [CAP, QCAP] = [dm.MAX_DEST_OPS, dm.MAX_QUARANTINE_SIBLINGS]
    const ok = () => {
      const bad = dirs.includes(dest) || c[4] > CAP || qList(dest).length > QCAP
      expect([c[2], c[5], c[8], bad]).toEqual([0, 0, 0, false])
    }
    seed(dest, 255, 'unrelated', 'u')
    seed(join(dest, 'skills'), 1000, 'stale', 's')
    await run(dest, source)
    expect(c.slice(0, 8)).toEqual([2, 130, 0, 0, 128, 0, 0, 1])
    ok()
    for (let r = 0; r < 9; r += 1) {
      seed(join(dest, 'skills'), 1000, 'stale', 's')
      const p = run(dest, source)
      await (r === 0 ? p : r === 1 ? expect(p).rejects.toThrow() : p.catch(() => undefined))
      ok()
    }
    for (let step = 0, left = rem(dest); step < 30 && left > 0; step += 1) {
      await run(dest, source).catch(() => undefined)
      ok()
      const next = rem(dest)
      expect(next).toBeLessThan(left)
      left = next
    }
    expect([rem(dest), qList(dest), ls(dest).length]).toEqual([0, [], 256])
  })

  it('bounds swaps, drains 253/256 active + 1,000 stale, and rejects deep trees', async () => {
    const mix = pair()
    seed(join(mix.dest, 'skills/a'), 256, 'f', 'old')
    for (let i = 0; i < 255; i += 1) {
      wf(join(mix.dest, `skills/b${i}`), 'old')
      mk(join(mix.source, `skills/b${i}`))
    }
    wf(join(mix.source, 'skills/a'), 'new')
    wf(join(mix.source, 'skills/b0/file'), 'x')
    await expect(run(mix.dest, mix.source)).rejects.toThrow()
    expect([c[2], c[5], c[8], c[4] <= dm.MAX_DEST_OPS]).toEqual([0, 0, 0, true])
    const q = '.skills.quarantine.0'
    for (const n of [253, 256]) {
      const sh = pair()
      seed(join(sh.source, 'skills'), n, 'v', 'ok')
      seed(join(sh.dest, 'skills'), 1000, 's', 'old')
      await run(sh.dest, sh.source)
      expect([c[4] <= dm.MAX_DEST_OPS, qList(sh.dest)]).toEqual([true, [q]])
      for (let s = 0, left = rem(sh.dest); s < 15 && qList(sh.dest).length > 0; s += 1) {
        await run(sh.dest, sh.source)
        const next = rem(sh.dest)
        expect([c[6], c[7], c[8], !dirs.includes(sh.dest) && next < left]).toEqual([0, 0, 0, true])
        left = next
      }
      expect([qList(sh.dest), ls(join(sh.dest, 'skills')).length]).toEqual([[], n])
    }
    const cases: [number, string, number][] = [
      [33, 'skills', 0],
      [33, q, 0]
    ]
    if (process.platform !== 'win32') {
      cases.push([260, 'skills', 0], [260, q, 0], [260, q, 200], [260, q, 256])
    }
    for (const [depth, sub, act] of cases) {
      const d = pair()
      if (act > 0) {
        seed(join(d.source, 'skills'), act, 'v', 'ok')
        seed(join(d.dest, 'skills'), act, 'v', 'ok')
      }
      const leaf = join(d.dest, sub, ...Array.from({ length: depth }, () => 'x'))
      mk(leaf)
      wf(join(leaf, 'old'), 'stale')
      await (depth === 33
        ? run(d.dest, d.source).then(() => expect(rem(d.dest)).toBe(0))
        : expect(run(d.dest, d.source)).rejects.toThrow(/Unreclaimable deep/))
      expect([c[8], c[9] <= 3 && !dirs.includes(d.dest)]).toEqual([0, true])
    }
  })

  it('coalesces 10 vs 100 concurrent same-home syncs into at most 2 scans', async () => {
    for (const n of [10, 100]) {
      const { dest, source } = pair()
      seed(join(source, 'skills'), 10, 's', 'ok')
      await sync(dest, source)
      reset()
      await Promise.all(Array.from({ length: n }, () => sync(dest, source)))
      expect([...c.slice(0, 8), c[8]], `concurrency ${n}`).toEqual([4, 44, 0, 40, 0, 0, 0, 0, 0])
    }
  })
})
