import type { PathLike } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(
  (): {
    symlink: ((target: PathLike, path: PathLike) => Error | null) | null
    rename: ((from: PathLike, to: PathLike) => Error | null) | null
  } => ({
    symlink: null,
    rename: null
  })
)

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    symlink: vi.fn(async (target, path, type) => {
      const error = hooks.symlink?.(target, path)
      if (error) {
        throw error
      }
      return actual.symlink(target, path, type)
    }),
    rename: vi.fn(async (from, to) => {
      const error = hooks.rename?.(from, to)
      if (error) {
        throw error
      }
      return actual.rename(from, to)
    })
  }
})

import { linkBotOwnSkills } from './bot-own-skills'
import { linksTo } from './bot-own-skills-dir-link'

const skillDoc = (name: string, body = 'Steps.'): string =>
  `---\nname: ${name}\ndescription: Skill ${name}\n---\n${body}\n`

async function writeText(root: string, rel: string, text: string): Promise<void> {
  const full = join(root, ...rel.split('/'))
  await mkdir(join(full, '..'), { recursive: true })
  await writeFile(full, text, 'utf8')
}

describe('bot own skills directory link resilience and path semantics', () => {
  let root: string
  let home: string

  beforeEach(async () => {
    hooks.symlink = null
    hooks.rename = null
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skills-dir-link-test-'))
    home = join(root, 'bot-home')
    await mkdir(home, { recursive: true })
  })

  afterEach(async () => {
    hooks.symlink = null
    hooks.rename = null
    await rm(root, { recursive: true, force: true })
  })

  it('falls back to per-skill links when creating the folder link throws', async () => {
    await writeText(home, 'skills/alpha/SKILL.md', skillDoc('alpha'))
    await writeText(home, 'skills/beta/SKILL.md', skillDoc('beta'))
    const realHome = await realpath(home)
    const claudeDir = join(realHome, '.claude', 'skills')

    hooks.symlink = (_target, path) =>
      String(path) === claudeDir ? Object.assign(new Error('EPERM'), { code: 'EPERM' }) : null

    await linkBotOwnSkills(home, { agent: 'claude' })

    expect((await lstat(join(home, '.claude/skills'))).isSymbolicLink()).toBe(false)
    expect(await readFile(join(home, '.claude/skills/alpha/SKILL.md'), 'utf8')).toContain(
      'Skill alpha'
    )
    expect(await readFile(join(home, '.claude/skills/beta/SKILL.md'), 'utf8')).toContain(
      'Skill beta'
    )
  })

  it('preserves existing per-skill links when migration cannot create the folder link', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await writeText(home, 'skills/alpha/SKILL.md', skillDoc('alpha'))
    await writeText(home, 'skills/beta/SKILL.md', skillDoc('beta'))
    const realHome = await realpath(home)
    await mkdir(join(home, '.claude/skills'), { recursive: true })
    await symlink(join(realHome, 'skills/alpha'), join(home, '.claude/skills/alpha'), linkType)
    await symlink(join(realHome, 'skills/beta'), join(home, '.claude/skills/beta'), linkType)

    hooks.symlink = () => Object.assign(new Error('EPERM'), { code: 'EPERM' })

    await linkBotOwnSkills(home, { agent: 'claude' })

    expect((await lstat(join(home, '.claude/skills'))).isSymbolicLink()).toBe(false)
    expect((await lstat(join(home, '.claude/skills/alpha'))).isSymbolicLink()).toBe(true)
    expect((await lstat(join(home, '.claude/skills/beta'))).isSymbolicLink()).toBe(true)
  })

  it('rebuilds per-skill links and cleans up the staged link if migration swap throws after clearing', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await writeText(home, 'skills/alpha/SKILL.md', skillDoc('alpha'))
    await writeText(home, 'skills/beta/SKILL.md', skillDoc('beta'))
    const realHome = await realpath(home)
    await mkdir(join(home, '.claude/skills'), { recursive: true })
    await symlink(join(realHome, 'skills/alpha'), join(home, '.claude/skills/alpha'), linkType)
    await symlink(join(realHome, 'skills/beta'), join(home, '.claude/skills/beta'), linkType)

    hooks.rename = () => Object.assign(new Error('EACCES'), { code: 'EACCES' })

    await linkBotOwnSkills(home, { agent: 'claude' })

    expect((await lstat(join(home, '.claude/skills'))).isSymbolicLink()).toBe(false)
    expect(await readFile(join(home, '.claude/skills/alpha/SKILL.md'), 'utf8')).toContain(
      'Skill alpha'
    )
    expect(await readFile(join(home, '.claude/skills/beta/SKILL.md'), 'utf8')).toContain(
      'Skill beta'
    )
    expect(await readdir(join(home, '.claude'))).toEqual(['skills'])
  })

  it.skipIf(process.platform === 'win32')(
    'keeps trailing backslashes distinct on POSIX and leaves such user links unmigrated',
    async () => {
      await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'Plain triage.'))
      await writeText(home, 'skills/triage\\/SKILL.md', skillDoc('triage-bs', 'Backslash dir.'))
      const realHome = await realpath(home)
      const backslashTarget = join(realHome, 'skills', 'triage\\')
      const plainTarget = join(realHome, 'skills', 'triage')

      await mkdir(join(home, '.claude/skills'), { recursive: true })
      const userLink = join(home, '.claude/skills/triage')
      await symlink(backslashTarget, userLink, 'dir')

      expect(await linksTo(userLink, plainTarget, 'darwin')).toBe(false)
      expect(await linksTo(userLink, plainTarget, 'linux')).toBe(false)
      expect(await linksTo(userLink, backslashTarget, 'darwin')).toBe(true)
      expect(await linksTo(userLink, plainTarget, 'win32')).toBe(true)

      await linkBotOwnSkills(home, { agent: 'claude', platform: 'darwin' })

      expect((await lstat(join(home, '.claude/skills'))).isSymbolicLink()).toBe(false)
      expect(await readFile(join(home, '.claude/skills/triage/SKILL.md'), 'utf8')).toContain(
        'Backslash dir.'
      )
    }
  )
})
