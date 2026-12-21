import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'

const FOLDERS = [[['skills'], ['skills']]] as const
const roots: string[] = []
const locked: string[] = []

function makePair() {
  const root = mkdtempSync(join(tmpdir(), 'orca-agy-skills-copy-'))
  roots.push(root)
  const dest = join(root, 'dest')
  const source = join(root, 'source')
  mkdirSync(dest, { recursive: true })
  mkdirSync(join(source, 'skills'), { recursive: true })
  return { dest, source }
}

function writeAt(path: string, content: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

afterEach(() => {
  for (const dir of locked.splice(0)) {
    try {
      chmodSync(dir, 0o700)
    } catch {
      // Ignore already-removed paths.
    }
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('copyAntigravityUserSkills', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'quarantines unreadable mode-0300 destinations and fails closed when quarantine is blocked',
    async () => {
      const { dest, source } = makePair()
      const srcSkill = join(source, 'skills', 'review', 'SKILL.md')
      writeAt(srcSkill, 'old')
      await copyAntigravityUserSkills(dest, source, FOLDERS)
      const destReview = join(dest, 'skills', 'review')
      expect(readFileSync(join(destReview, 'SKILL.md'), 'utf8')).toBe('old')

      rmSync(srcSkill)
      chmodSync(destReview, 0o300)
      locked.push(destReview)
      await copyAntigravityUserSkills(dest, source, FOLDERS)
      expect(existsSync(join(destReview, 'SKILL.md'))).toBe(false)
      expect(readdirSync(dest).some((name) => name.includes('.quarantine.'))).toBe(false)

      const blocked = makePair()
      const folders = [
        [
          ['config', 'skills'],
          ['config', 'skills']
        ]
      ] as const
      const cfgSkill = join(blocked.source, 'config', 'skills', 'review', 'SKILL.md')
      writeAt(cfgSkill, 'old')
      await copyAntigravityUserSkills(blocked.dest, blocked.source, folders)
      rmSync(cfgSkill)
      const destConfig = join(blocked.dest, 'config')
      const blockedReview = join(destConfig, 'skills', 'review')
      chmodSync(blockedReview, 0o300)
      chmodSync(destConfig, 0o500)
      locked.push(destConfig, blockedReview)
      await expect(
        copyAntigravityUserSkills(blocked.dest, blocked.source, folders)
      ).rejects.toThrow()
    }
  )

  it('stops before depth 7 on a 10-level source tree', async () => {
    const { dest, source } = makePair()
    let cur = join(source, 'skills')
    for (let level = 1; level <= 10; level += 1) {
      cur = join(cur, `d${level}`)
      writeAt(join(cur, `f${level}.md`), `level-${level}`)
    }
    await copyAntigravityUserSkills(dest, source, FOLDERS)
    let destCur = join(dest, 'skills')
    for (let level = 1; level <= 6; level += 1) {
      destCur = join(destCur, `d${level}`)
      expect(lstatSync(destCur).isDirectory()).toBe(true)
      expect(readFileSync(join(destCur, `f${level}.md`), 'utf8')).toBe(`level-${level}`)
    }
    expect(existsSync(join(destCur, 'd7'))).toBe(false)
  })

  it('charges rejected oversized files against the visited cap and skips entry 311', async () => {
    const { dest, source } = makePair()
    const oversized = Buffer.alloc(256 * 1024 + 1, 0x61)
    for (let i = 0; i < 310; i += 1) {
      writeAt(join(source, 'skills', 'a', `big-${String(i).padStart(3, '0')}.md`), oversized)
    }
    writeAt(join(source, 'skills', 'b', 'zzz.md'), 'tail')
    await copyAntigravityUserSkills(dest, source, FOLDERS)
    expect(existsSync(join(dest, 'skills', 'b', 'zzz.md'))).toBe(false)
    expect(readdirSync(join(dest, 'skills', 'a'))).toEqual([])

    const flat = makePair()
    writeAt(join(flat.source, 'skills', 'aaa.md'), 'head')
    for (let i = 0; i < 310; i += 1) {
      writeAt(join(flat.source, 'skills', `big-${String(i).padStart(3, '0')}.md`), oversized)
    }
    writeAt(join(flat.source, 'skills', 'zzz.md'), 'tail')
    await copyAntigravityUserSkills(flat.dest, flat.source, FOLDERS)
    expect(
      existsSync(join(flat.dest, 'skills', 'aaa.md')) &&
        existsSync(join(flat.dest, 'skills', 'zzz.md'))
    ).toBe(false)
  })

  it('does not prune existing skills on overflow and recovers once back under cap', async () => {
    const { dest, source } = makePair()
    const skills = join(source, 'skills')
    writeAt(join(skills, 'zzz-keep', 'SKILL.md'), 'keep-v1')
    await copyAntigravityUserSkills(dest, source, FOLDERS)
    expect(readFileSync(join(dest, 'skills', 'zzz-keep', 'SKILL.md'), 'utf8')).toBe('keep-v1')

    for (let i = 0; i < 270; i += 1) {
      writeAt(join(skills, 'a-overflow', `e-${String(i).padStart(3, '0')}.md`), 'x')
    }
    writeAt(join(skills, 'zzz-after', 'SKILL.md'), 'after-v1')
    await copyAntigravityUserSkills(dest, source, FOLDERS)
    expect(readFileSync(join(dest, 'skills', 'zzz-keep', 'SKILL.md'), 'utf8')).toBe('keep-v1')
    expect(existsSync(join(dest, 'skills', 'zzz-after', 'SKILL.md'))).toBe(false)

    rmSync(join(skills, 'a-overflow'), { recursive: true, force: true })
    await copyAntigravityUserSkills(dest, source, FOLDERS)
    expect(readFileSync(join(dest, 'skills', 'zzz-keep', 'SKILL.md'), 'utf8')).toBe('keep-v1')
    expect(readFileSync(join(dest, 'skills', 'zzz-after', 'SKILL.md'), 'utf8')).toBe('after-v1')
    expect(existsSync(join(dest, 'skills', 'a-overflow'))).toBe(false)
  })
})
