import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'
import { MAX_QUARANTINE_SIBLINGS } from './antigravity-private-skills-dest'

const FOLDERS = [[['skills'], ['skills']]] as const
const CFG = ['config', 'skills'] as const
const POSIX = process.platform !== 'win32' && process.getuid?.() !== 0
const [roots, locked]: [string[], string[]] = [[], []]
const qList = (d: string) => fs.readdirSync(d).filter((n) => n.includes('.quarantine.'))
const read = (p: string) => fs.readFileSync(p, 'utf8')
const run = (d: string, s: string) => copyAntigravityUserSkills(d, s, FOLDERS)
const lock = (p: string, m: number) => (fs.chmodSync(p, m), locked.push(p))
const rmrf = (p: string) => fs.rmSync(p, { recursive: true, force: true })
const writeAt = (p: string, body: string | Buffer) => {
  fs.mkdirSync(dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
const seed = (dir: string, n: number, prefix: string, body: string | Buffer) => {
  fs.mkdirSync(dir, { recursive: true })
  for (let i = 0; i < n; i += 1) {
    fs.writeFileSync(join(dir, `${prefix}-${String(i).padStart(4, '0')}.md`), body)
  }
}
const makePair = () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'orca-agy-skills-copy-'))
  roots.push(root)
  const [dest, source] = [join(root, 'dest'), join(root, 'source')]
  fs.mkdirSync(dest, { recursive: true })
  fs.mkdirSync(join(source, 'skills'), { recursive: true })
  return { dest, source }
}

afterEach(() => {
  locked.splice(0).forEach((d) => {
    try {
      fs.chmodSync(d, 0o700)
    } catch {
      /* removed */
    }
  })
  roots.splice(0).forEach(rmrf)
})

describe('copyAntigravityUserSkills', () => {
  it.skipIf(!POSIX)('quarantines mode-0300 dest and fails closed when blocked', async () => {
    const { dest, source } = makePair()
    const srcSkill = join(source, 'skills', 'review', 'SKILL.md')
    writeAt(srcSkill, 'old')
    await run(dest, source)
    const destReview = join(dest, 'skills', 'review')
    expect(read(join(destReview, 'SKILL.md'))).toBe('old')
    fs.rmSync(srcSkill)
    lock(destReview, 0o300)
    await run(dest, source)
    expect([fs.existsSync(join(destReview, 'SKILL.md')), qList(dest)]).toEqual([false, []])

    const b = makePair()
    const cfgFolders = [[CFG, CFG]] as const
    const cfgSkill = join(b.source, 'config', 'skills', 'review', 'SKILL.md')
    writeAt(cfgSkill, 'old')
    await copyAntigravityUserSkills(b.dest, b.source, cfgFolders)
    fs.rmSync(cfgSkill)
    lock(join(b.dest, 'config', 'skills', 'review'), 0o300)
    lock(join(b.dest, 'config'), 0o500)
    await expect(copyAntigravityUserSkills(b.dest, b.source, cfgFolders)).rejects.toThrow()
  })

  it('stops before depth 7 and deterministically enforces the 256-entry cap', async () => {
    const { dest, source } = makePair()
    let [srcCur, destCur] = [join(source, 'skills'), join(dest, 'skills')]
    for (let l = 1; l <= 10; l += 1) {
      writeAt(join((srcCur = join(srcCur, `d${l}`)), `f${l}.md`), `level-${l}`)
    }
    await run(dest, source)
    for (let l = 1; l <= 6; l += 1) {
      destCur = join(destCur, `d${l}`)
      expect(fs.lstatSync(destCur).isDirectory()).toBe(true)
      expect(read(join(destCur, `f${l}.md`))).toBe(`level-${l}`)
    }
    expect(fs.existsSync(join(destCur, 'd7'))).toBe(false)

    const ov = makePair()
    seed(join(ov.source, 'skills', 'a'), 310, 'big', Buffer.alloc(256 * 1024 + 1, 0x61))
    writeAt(join(ov.source, 'skills', 'b', 'zzz.md'), 'tail')
    await run(ov.dest, ov.source)
    expect(fs.existsSync(join(ov.dest, 'skills', 'b', 'zzz.md'))).toBe(false)
    expect(fs.readdirSync(join(ov.dest, 'skills', 'a'))).toEqual([])

    const flat = makePair()
    seed(join(flat.source, 'skills'), 270, 'f', 'x')
    await run(flat.dest, flat.source)
    expect(fs.readdirSync(join(flat.dest, 'skills')).length).toBe(256)
  })

  it('preserves skills on overflow, write failure, and unreadable source subdirs', async () => {
    const { dest, source } = makePair()
    const skills = join(source, 'skills')
    const [destKeep, destAfter] = [
      join(dest, 'skills', 'zzz-keep', 'SKILL.md'),
      join(dest, 'skills', 'zzz-after', 'SKILL.md')
    ]
    writeAt(join(skills, 'zzz-keep', 'SKILL.md'), 'keep')
    await run(dest, source)
    seed(join(skills, 'a'), 270, 'e', 'x')
    writeAt(join(skills, 'zzz-after', 'SKILL.md'), 'after')
    await run(dest, source)
    expect([read(destKeep), fs.existsSync(destAfter)]).toEqual(['keep', false])
    if (POSIX) {
      const [destA, srcKeep] = [join(dest, 'skills', 'a'), join(skills, 'zzz-keep')]
      lock(destA, 0o500)
      seed(join(skills, 'a'), 270, 'e', 'y')
      await expect(run(dest, source)).rejects.toThrow()
      expect(read(destKeep)).toBe('keep')
      fs.chmodSync(destA, 0o700)
      rmrf(join(skills, 'a'))
      lock(srcKeep, 0o300)
      await run(dest, source)
      expect(read(destKeep)).toBe('keep')
      fs.chmodSync(srcKeep, 0o700)
    } else {
      rmrf(join(skills, 'a'))
    }
    await run(dest, source)
    expect([read(destAfter), fs.existsSync(join(dest, 'skills', 'a'))]).toEqual(['after', false])
  })

  it('bounds quarantine siblings and incrementally drains retired files back to zero', async () => {
    const { dest, source } = makePair()
    const srcSkills = join(source, 'skills')
    for (let cycle = 0; cycle < 3; cycle += 1) {
      for (const tag of ['a', 'b']) {
        rmrf(srcSkills)
        seed(srcSkills, 270, `c${cycle}${tag}`, 'x')
        await run(dest, source)
      }
      rmrf(srcSkills)
      fs.mkdirSync(srcSkills, { recursive: true })
      await run(dest, source)
      expect(qList(dest).length).toBeLessThanOrEqual(MAX_QUARANTINE_SIBLINGS)
    }
    await run(dest, source)
    expect([qList(dest), fs.readdirSync(join(dest, 'skills'))]).toEqual([[], []])
  })
})
