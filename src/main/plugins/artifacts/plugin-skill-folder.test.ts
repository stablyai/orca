import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as FsModule from 'node:fs/promises'
import type { PathLike, StatOptions } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isTransientReadError, resolvePluginSkills } from './plugin-skill-folder'

const failingPath = vi.hoisted(() => {
  const state: { suffix: string | null } = { suffix: null }
  return state
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsModule>()
  const lstat = async (target: PathLike, options?: StatOptions) => {
    if (failingPath.suffix && String(target).endsWith(failingPath.suffix)) {
      throw Object.assign(new Error(`EIO: i/o error, lstat '${String(target)}'`), { code: 'EIO' })
    }
    return fs.lstat(target, options)
  }
  return { ...fs, lstat }
})

let plugin = ''

beforeEach(async () => {
  plugin = await mkdtemp(join(tmpdir(), 'orca-plugin-skill-folder-'))
  await mkdir(join(plugin, 'skills', 'review'), { recursive: true })
  await writeFile(
    join(plugin, 'skills', 'review', 'SKILL.md'),
    '---\nname: review\ndescription: Reviews.\n---\n'
  )
})

afterEach(async () => {
  failingPath.suffix = null
  await rm(plugin, { recursive: true, force: true })
})

describe('resolvePluginSkills', () => {
  it('fails as a read error when it cannot check for SKILL.md, not as a folder without one', async () => {
    failingPath.suffix = `review${sep}SKILL.md`
    const error = await resolvePluginSkills(plugin, [{ path: 'skills' }]).catch((e: unknown) => e)
    expect(isTransientReadError(error)).toBe(true)
  })

  it('refuses a skill file not spelled exactly SKILL.md, which packaging would refuse', async () => {
    await mkdir(join(plugin, 'lower', 'notes'), { recursive: true })
    await writeFile(
      join(plugin, 'lower', 'notes', 'skill.md'),
      '---\nname: notes\ndescription: Notes.\n---\n'
    )
    await expect(resolvePluginSkills(plugin, [{ path: 'lower/notes' }])).rejects.toThrow(
      'skill lower/notes: holds "skill.md"; the skill file must be spelled SKILL.md'
    )
  })

  it('still finds the skill when nothing fails', async () => {
    const skills = await resolvePluginSkills(plugin, [{ path: 'skills' }])
    expect(skills.map((skill) => skill.name)).toEqual(['review'])
  })
})
