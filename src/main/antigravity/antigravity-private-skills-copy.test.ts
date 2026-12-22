import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'

const [FOLDERS, CFG] = [[[['skills'], ['skills']]] as const, ['config', 'skills'] as const]
const POSIX = process.platform !== 'win32' && process.getuid?.() !== 0
const [roots, locked]: [string[], string[]] = [[], []]
const { existsSync: ex, readdirSync: ls, rmSync: rm, chmodSync: ch, writeFileSync: wf } = fs
const mk = (p: string) => fs.mkdirSync(p, { recursive: true })
const rd = (p: string) => fs.readFileSync(p, 'utf8')
const qList = (d: string) => ls(d).filter((n) => n.includes('.quarantine.'))
const run = (t: { d: string; s: string }) => copyAntigravityUserSkills(t.d, t.s, FOLDERS)
const lock = (p: string, m: number) => (ch(p, m), locked.push(p))
const rmrf = (p: string) => rm(p, { recursive: true, force: true })
const put = (p: string, b: string) => (mk(dirname(p)), wf(p, b))
const seed = (d: string, n: number, p: string, b: string | Buffer) => (
  mk(d),
  Array.from({ length: n }, (_, i) => wf(join(d, `${p}-${i}.md`), b))
)
const pair = () => {
  const r = fs.mkdtempSync(join(tmpdir(), 'orca-agy-skills-copy-'))
  const [d, s] = [join(r, 'dest'), join(r, 'source')]
  const [ds, ss] = [join(d, 'skills'), join(s, 'skills')]
  return (roots.push(r), mk(d), mk(ss), { d, s, ds, ss })
}

afterEach(() => {
  locked.splice(0).forEach((d) => ex(d) && ch(d, 0o700))
  roots.splice(0).forEach(rmrf)
})

describe('copyAntigravityUserSkills', () => {
  it.skipIf(!POSIX)('quarantines mode-0300 dest and fails closed when blocked', async () => {
    const [a, b] = [pair(), pair()]
    const [s1, d1] = [join(a.ss, 'review/SKILL.md'), join(a.ds, 'review')]
    put(s1, 'old')
    await run(a)
    expect(rd(join(d1, 'SKILL.md'))).toBe('old')
    rm(s1)
    lock(d1, 0o300)
    await run(a)
    expect([ex(join(d1, 'SKILL.md')), qList(a.d)]).toEqual([false, []])
    const s2 = join(b.s, 'config/skills/review/SKILL.md')
    const runCfg = () => copyAntigravityUserSkills(b.d, b.s, [[CFG, CFG]])
    put(s2, 'old')
    await runCfg()
    rm(s2)
    lock(join(b.d, 'config/skills/review'), 0o300)
    lock(join(b.d, 'config'), 0o500)
    await expect(runCfg()).rejects.toThrow()
  })

  it('stops before depth 7 and deterministically enforces the 256-entry cap', async () => {
    const [t, ov, flat] = [pair(), pair(), pair()]
    let [sc, dc] = [t.ss, t.ds]
    for (let l = 1; l <= 10; l += 1) {
      put(join((sc = join(sc, `d${l}`)), `f${l}.md`), `level-${l}`)
    }
    await run(t)
    for (let l = 1; l <= 6; l += 1) {
      const [dir, f] = [(dc = join(dc, `d${l}`)), join(dc, `f${l}.md`)]
      expect([fs.lstatSync(dir).isDirectory(), rd(f)]).toEqual([true, `level-${l}`])
    }
    expect(ex(join(dc, 'd7'))).toBe(false)
    seed(join(ov.ss, 'a'), 310, 'big', Buffer.alloc(256 * 1024 + 1, 0x61))
    put(join(ov.ss, 'b/zzz.md'), 'tail')
    await run(ov)
    expect([ex(join(ov.ds, 'b/zzz.md')), ls(join(ov.ds, 'a'))]).toEqual([false, []])
    seed(flat.ss, 270, 'f', 'x')
    await run(flat)
    expect(ls(flat.ds).length).toBe(256)
  })

  it('preserves skills on overflow, write failure, and unreadable source subdirs', async () => {
    const t = pair()
    const [keep, after] = [join(t.ds, 'zzz-keep/SKILL.md'), join(t.ds, 'zzz-after/SKILL.md')]
    put(join(t.ss, 'zzz-keep/SKILL.md'), 'keep')
    await run(t)
    seed(join(t.ss, 'a'), 270, 'e', 'x')
    put(join(t.ss, 'zzz-after/SKILL.md'), 'after')
    await run(t)
    expect([rd(keep), ex(after)]).toEqual(['keep', false])
    if (POSIX) {
      const [da, sk] = [join(t.ds, 'a'), join(t.ss, 'zzz-keep')]
      seed(join(t.ss, 'a'), 270, 'e', 'y')
      await expect((lock(da, 0o500), run(t))).rejects.toThrow()
      expect((ch(da, 0o700), rd(keep))).toBe('keep')
      rmrf(join(t.ss, 'a'))
      await (lock(sk, 0o300), run(t))
      expect((ch(sk, 0o700), rd(keep))).toBe('keep')
    } else {
      rmrf(join(t.ss, 'a'))
    }
    await run(t)
    expect([rd(after), ex(join(t.ds, 'a'))]).toEqual(['after', false])
  })
})
