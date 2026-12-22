// Perf contract: private user-skill staging bounds source enumeration, rejected-file opens,
// active/drain destination budgets, O(1) quarantine slots, live handles, and coalesced syncs (#76309).
import * as fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import type * as Directory from '../../shared/open-directory'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'
import * as dm from './antigravity-private-skills-dest'

// [openDirectory, dirReads, readdir, fileOpens, unlink, rm, writeFile, rename, live, peak, rmdir, visits]
const c = vi.hoisted(() => Array<number>(12).fill(0))
const [dirs, hooks] = vi.hoisted((): [string[], { w: Error | null }] => [[], { w: null }])
const real = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : p)

const track = <T extends { close: () => Promise<void> }>(h: T): T => {
  let open = ((c[8] += 1), (c[9] = Math.max(c[9], c[8])), true)
  const cl = h.close.bind(h)
  return ((h.close = () => (open && ((open = false), (c[8] -= 1)), cl())), h)
}
vi.mock('../../shared/open-directory', async (importOriginal) => {
  const a = await importOriginal<typeof Directory>()
  return {
    ...a,
    openDirectory: async (path: string) => {
      const h = track(((c[0] += 1), dirs.push(real(path)), await a.openDirectory(path)))
      const rd = h.read.bind(h)
      const read = () => ((c[1] += 1), rd()).then((e) => (e && (c[11] += 1), e))
      return (vi.spyOn(h, 'read').mockImplementation(read), h)
    }
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const a = await importOriginal<typeof FsPromises>()
  const dirFlag = fs.constants.O_DIRECTORY ?? 0
  return {
    ...a,
    open: async (...x) => (
      typeof x[1] === 'number' && dirFlag !== 0 && (x[1] & dirFlag) !== 0 ? 0 : (c[3] += 1),
      track(await a.open(...x))
    ),
    readdir: (...x: Parameters<typeof a.readdir>) => ((c[2] += 1), a.readdir(...x)),
    unlink: (...x) => ((c[4] += 1), a.unlink(...x)),
    rm: (...x) => ((c[5] += 1), a.rm(...x)),
    rmdir: (...x) => ((c[10] += 1), a.rmdir(...x)),
    rename: (...x) => ((c[7] += 1), a.rename(...x)),
    writeFile: (...x) => ((c[6] += 1), hooks.w ? Promise.reject(hooks.w) : a.writeFile(...x))
  } satisfies Omit<typeof FsPromises, 'readdir'> & { readdir: unknown }
})

const FOLDERS = [[['skills'], ['skills']]] as const
const [Q0, Q1] = ['.skills.quarantine.0', '.skills.quarantine.1']
const listings = (opens: number) => (process.platform === 'win32' ? opens : 0)
const POSIX = process.platform !== 'win32' && process.getuid?.() !== 0
const [roots, locked]: [string[], string[]] = [[], []]
const { readdirSync: ls, writeFileSync: wf } = fs
const mk = (p: string) => fs.mkdirSync(p, { recursive: true })
const reset = () => (c.fill(0), (dirs.length = 0))
const qList = (d: string) => ls(d).filter((n) => n.includes('.quarantine.'))
const opened = (d: string) => dirs.includes(real(d))
const rem = (d: string) =>
  qList(d).reduce((s, q) => s + ls(join(d, q)).length + 1, ls(join(d, 'skills')).length)
const pair = () => {
  const r = fs.mkdtempSync(join(tmpdir(), 'orca-agy-skills-perf-'))
  const [d, s] = [join(r, 'dest'), join(r, 'source')]
  const [ds, ss] = [join(d, 'skills'), join(s, 'skills')]
  return (roots.push(r), mk(d), mk(ss), { d, s, ds, ss })
}
type Pair = ReturnType<typeof pair>
const sync = (t: Pair) => copyAntigravityUserSkills(t.d, t.s, FOLDERS)
const run = (t: Pair) => (reset(), sync(t))
const seed = (d: string, n: number, p: string, b: string | Buffer) => (
  mk(d),
  Array.from({ length: n }, (_, i) => wf(join(d, `${p}-${i}.md`), b))
)

beforeEach(() => ((hooks.w = null), reset()))
afterEach(() => {
  hooks.w = null
  locked.splice(0).forEach((d) => fs.existsSync(d) && fs.chmodSync(d, 0o700))
  roots.splice(0).forEach((r) => fs.rmSync(r, { recursive: true, force: true }))
})

describe('copyAntigravityUserSkills operation-count bounds (N vs 10N)', () => {
  it('bounds wide valid, unchanged (incl. 0-byte), and oversized trees at 100 vs 1,000', async () => {
    const big = Buffer.alloc(256 * 1024 + 1, 0x61)
    const exp = (t: Pair, v: readonly number[]) =>
      run(t).then(() => expect(c.slice(0, 8)).toEqual([...v]))
    for (const [n, cold, warm] of [
      [100, [2, 102, listings(2), 100, 0, 0, 100, 100], [2, 202, listings(2), 200, 0, 0, 0, 0]],
      [1000, [1, 257, listings(1), 256, 0, 0, 256, 256], [1, 257, listings(1), 512, 0, 0, 0, 0]]
    ] as const) {
      const [a, b] = [pair(), pair()]
      seed(a.ss, n, 'f', 'a')
      await exp(a, cold)
      await exp(a, warm)
      seed(b.ss, n, 'big', big)
      // Windows rejects oversized files by lstat before open. POSIX checks the open descriptor.
      const opens = process.platform === 'win32' ? 0 : cold[3]
      await exp(b, [...cold.slice(0, 3), opens, 0, 0, 0, 0])
      expect(ls(b.ds)).toEqual([])
    }
    const z = pair()
    await sync((wf(join(z.ss, 'empty.md'), ''), z))
    await run(z)
    expect([c[3], c[6], c[7], c[8]]).toEqual([1, 0, 0, 0])
  })

  it('bounds stale pruning, skips parent opendir with 255 siblings, and reclaims to 0', async () => {
    const [s100, t] = [pair(), pair()]
    seed(s100.ds, 100, 'stale', 's')
    await run(s100)
    expect(c.slice(0, 8)).toEqual([2, 102, listings(2), 0, 100, 0, 0, 0])
    const [CAP, QCAP] = [dm.MAX_DEST_OPS, dm.MAX_QUARANTINE_SIBLINGS]
    const ok = () => {
      const bad = opened(t.d) || c[4] > CAP || qList(t.d).length > QCAP
      expect([c[2], c[5], c[8], bad]).toEqual([listings(c[0]), 0, 0, false])
    }
    seed(t.d, 255, 'unrelated', 'u')
    for (let r = 0; r < 10; r += 1) {
      seed(t.ds, 1000, 'stale', 's')
      const p = run(t)
      await (r < 2 ? p : r === 2 ? expect(p).rejects.toThrow() : p.catch(() => undefined))
      if (r === 0) {
        expect(c.slice(0, 8)).toEqual([2, 130, listings(2), 0, 128, 0, 0, 1])
      }
      ok()
    }
    for (let step = 0, left = rem(t.d); step < 30 && left > 0; step += 1) {
      await run(t).catch(() => undefined)
      ok()
      expect(rem(t.d)).toBeLessThan(left)
      left = rem(t.d)
    }
    expect([rem(t.d), qList(t.d), ls(t.d).length]).toEqual([0, [], 256])
  })

  it('bounds swaps, drains 253/256 active, shares drain on ENOSPC, and charges retries', async () => {
    const mix = pair()
    seed(join(mix.ds, 'a'), 256, 'f', 'old')
    for (let i = 0; i < 255; i += 1) {
      wf(join(mix.ds, `b${i}`), 'old')
      mk(join(mix.ss, `b${i}`))
    }
    wf(join(mix.ss, 'a'), 'new')
    wf(join(mix.ss, 'b0/file'), 'x')
    await expect(run(mix)).rejects.toThrow()
    expect([c[2], c[5], c[8], c[4] <= dm.MAX_DEST_OPS]).toEqual([listings(c[0]), 0, 0, true])
    for (const n of [253, 256]) {
      const sh = pair()
      seed(sh.ss, n, 'v', 'ok')
      seed(sh.ds, 1000, 's', 'old')
      await run(sh)
      expect([c[4] <= dm.MAX_DEST_OPS, qList(sh.d)]).toEqual([true, [Q0]])
      for (let s = 0, left = rem(sh.d); s < 15 && qList(sh.d).length > 0; s += 1) {
        await run(sh)
        expect([c[6], c[7], c[8], !opened(sh.d) && rem(sh.d) < left]).toEqual([0, 0, 0, true])
        left = rem(sh.d)
      }
      expect([qList(sh.d), ls(sh.ds).length]).toEqual([[], n])
    }
    const en = pair()
    seed(en.ds, 1000, 's', 'old')
    seed(join(en.d, Q0), 1, 'q', 'old')
    seed(join(en.d, Q1), 1000, 'q', 'old')
    hooks.w = Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    await expect(run((wf(join(en.ss, 'v.md'), 'ok'), en))).rejects.toThrow('ENOSPC')
    hooks.w = null
    const okOps = c[11] - 1 + c[4] + c[10] <= dm.ACTIVE_DEST_OPS + dm.QUARANTINE_DRAIN_OPS
    const qLen = [ls(join(en.d, Q0)).length, ls(join(en.d, Q1)).length]
    const want = [255, 1, true, 872, 874, 0, false]
    expect([c[4], c[10], okOps, ...qLen, c[8], opened(en.d)]).toEqual(want)
    await run(en)
    expect([ls(en.ds), c[8], opened(en.d)]).toEqual([['v.md'], 0, false])
    if (POSIX) {
      const p = pair()
      for (let i = 0; i < 64; i += 1) {
        const sub = join(p.d, Q0, `d${i}`)
        wf((mk(sub), join(sub, 'f.md')), 'old')
        locked.push((fs.chmodSync(sub, 0o500), sub))
      }
      for (let i = 0; i < 6 && (i === 0 || qList(p.d).length > 0); i += 1) {
        await run(p)
        const ok = c[11] + c[4] + c[10] <= dm.QUARANTINE_DRAIN_OPS
        expect([ok, c[8], opened(p.d)]).toEqual([true, 0, false])
      }
      expect(qList(p.d)).toEqual([])
    }
    const deep: [number, string, number][] = [
      [33, 'skills', 0],
      [33, Q0, 0]
    ]
    if (process.platform !== 'win32') {
      deep.push([260, 'skills', 0], [260, Q0, 0], [260, Q0, 200], [260, Q0, 256])
    }
    for (const [depth, sub, act] of deep) {
      const t = pair()
      for (const dir of act ? [t.ss, t.ds] : []) {
        seed(dir, act, 'v', 'ok')
      }
      const leaf = join(t.d, sub, ...Array<string>(depth).fill('x'))
      wf((mk(leaf), join(leaf, 'old')), 'stale')
      await (depth === 33
        ? run(t).then(() => expect(rem(t.d)).toBe(0))
        : expect(run(t)).rejects.toThrow(/Unreclaimable deep/))
      expect([c[8], c[9] <= 3 && !opened(t.d)]).toEqual([0, true])
    }
  })

  it('coalesces 10 vs 100 concurrent same-home syncs into at most 2 scans', async () => {
    for (const n of [10, 100]) {
      const t = pair()
      seed(t.ss, 10, 's', 'ok')
      await sync(t)
      reset()
      await Promise.all(Array.from({ length: n }, () => sync(t)))
      expect([...c.slice(0, 8), c[8]], `concurrency ${n}`).toEqual([
        4,
        44,
        listings(4),
        40,
        0,
        0,
        0,
        0,
        0
      ])
    }
  })
})
