import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'
import { MAX_QUARANTINE_SIBLINGS as QCAP } from './antigravity-private-skills-dest'

const FOLDERS = [[['skills'], ['skills']]] as const
const CFG = ['config', 'skills'] as const
const POSIX = process.platform !== 'win32' && process.getuid?.() !== 0
const [roots, locked]: [string[], string[]] = [[], []]
const { existsSync: ex, readdirSync: ls, rmSync: rm, chmodSync: ch } = fs
const mk = (p: string) => fs.mkdirSync(p, { recursive: true })
const rd = (p: string) => fs.readFileSync(p, 'utf8')
const qList = (d: string) => ls(d).filter((n) => n.includes('.quarantine.'))
const run = (d: string, s: string) => copyAntigravityUserSkills(d, s, FOLDERS)
const lock = (p: string, m: number) => (ch(p, m), locked.push(p))
const rmrf = (p: string) => rm(p, { recursive: true, force: true })
const put = (p: string, b: string) => (mk(dirname(p)), fs.writeFileSync(p, b))
const seed = (d: string, n: number, p: string, b: string | Buffer) => {
  mk(d)
  for (let i = 0; i < n; i += 1) {
    fs.writeFileSync(join(d, `${p}-${String(i).padStart(4, '0')}.md`), b)
  }
}
const pair = () => {
  const r = fs.mkdtempSync(join(tmpdir(), 'orca-agy-skills-copy-'))
  roots.push(r)
  mk(join(r, 'dest'))
  mk(join(r, 'source/skills'))
  return { dest: join(r, 'dest'), source: join(r, 'source') }
}

afterEach(() => {
  locked.splice(0).forEach((d) => ex(d) && ch(d, 0o700))
  roots.splice(0).forEach(rmrf)
})

describe('copyAntigravityUserSkills', () => {
  it.skipIf(!POSIX)('quarantines mode-0300 dest and fails closed when blocked', async () => {
    const [{ dest, source }, b] = [pair(), pair()]
    const [s1, d1] = [join(source, 'skills/review/SKILL.md'), join(dest, 'skills/review')]
    put(s1, 'old')
    await run(dest, source)
    expect(rd(join(d1, 'SKILL.md'))).toBe('old')
    rm(s1)
    lock(d1, 0o300)
    await run(dest, source)
    expect([ex(join(d1, 'SKILL.md')), qList(dest)]).toEqual([false, []])
    const s2 = join(b.source, 'config/skills/review/SKILL.md')
    put(s2, 'old')
    await copyAntigravityUserSkills(b.dest, b.source, [[CFG, CFG]])
    rm(s2)
    lock(join(b.dest, 'config/skills/review'), 0o300)
    lock(join(b.dest, 'config'), 0o500)
    await expect(copyAntigravityUserSkills(b.dest, b.source, [[CFG, CFG]])).rejects.toThrow()
  })

  it('stops before depth 7 and deterministically enforces the 256-entry cap', async () => {
    const [{ dest, source }, ov, flat] = [pair(), pair(), pair()]
    let [sc, dc] = [join(source, 'skills'), join(dest, 'skills')]
    for (let l = 1; l <= 10; l += 1) {
      put(join((sc = join(sc, `d${l}`)), `f${l}.md`), `level-${l}`)
    }
    await run(dest, source)
    for (let l = 1; l <= 6; l += 1) {
      const [dir, f] = [(dc = join(dc, `d${l}`)), join(dc, `f${l}.md`)]
      expect([fs.lstatSync(dir).isDirectory(), rd(f)]).toEqual([true, `level-${l}`])
    }
    expect(ex(join(dc, 'd7'))).toBe(false)
    seed(join(ov.source, 'skills/a'), 310, 'big', Buffer.alloc(256 * 1024 + 1, 0x61))
    put(join(ov.source, 'skills/b/zzz.md'), 'tail')
    await run(ov.dest, ov.source)
    const [ob, oa] = [join(ov.dest, 'skills/b/zzz.md'), join(ov.dest, 'skills/a')]
    expect([ex(ob), ls(oa)]).toEqual([false, []])
    seed(join(flat.source, 'skills'), 270, 'f', 'x')
    await run(flat.dest, flat.source)
    expect(ls(join(flat.dest, 'skills')).length).toBe(256)
  })

  it('preserves skills on overflow, write failure, and unreadable source subdirs', async () => {
    const { dest, source } = pair()
    const [skills, keep] = [join(source, 'skills'), join(dest, 'skills/zzz-keep/SKILL.md')]
    const after = join(dest, 'skills/zzz-after/SKILL.md')
    put(join(skills, 'zzz-keep/SKILL.md'), 'keep')
    await run(dest, source)
    seed(join(skills, 'a'), 270, 'e', 'x')
    put(join(skills, 'zzz-after/SKILL.md'), 'after')
    await run(dest, source)
    expect([rd(keep), ex(after)]).toEqual(['keep', false])
    if (POSIX) {
      const destA = join(dest, 'skills/a')
      lock(destA, 0o500)
      seed(join(skills, 'a'), 270, 'e', 'y')
      await expect(run(dest, source)).rejects.toThrow()
      expect(rd(keep)).toBe('keep')
      ch(destA, 0o700)
    }
    rmrf(join(skills, 'a'))
    if (POSIX) {
      const srcKeep = join(skills, 'zzz-keep')
      lock(srcKeep, 0o300)
      await run(dest, source)
      expect(rd(keep)).toBe('keep')
      ch(srcKeep, 0o700)
    }
    await run(dest, source)
    expect([rd(after), ex(join(dest, 'skills/a'))]).toEqual(['after', false])
  })

  it('bounds quarantine siblings and incrementally drains retired files back to zero', async () => {
    const { dest, source } = pair()
    const srcSkills = join(source, 'skills')
    for (let cycle = 0; cycle < 3; cycle += 1) {
      for (const tag of ['a', 'b']) {
        rmrf(srcSkills)
        seed(srcSkills, 270, `c${cycle}${tag}`, 'x')
        await run(dest, source)
      }
      rmrf(srcSkills)
      mk(srcSkills)
      await run(dest, source)
      expect(qList(dest).length).toBeLessThanOrEqual(QCAP)
    }
    for (let i = 0; i < 6 && qList(dest).length > 0; i += 1) {
      await run(dest, source)
    }
    expect([qList(dest), ls(join(dest, 'skills'))]).toEqual([[], []])
  })
})
