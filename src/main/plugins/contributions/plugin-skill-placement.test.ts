import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolvePluginSkills } from '../artifacts/plugin-skill-folder'
import { placePluginSkills, type PluginSkillPlacementContext } from './plugin-skill-placement'

let dir: string
let plugin: string
let context: PluginSkillPlacementContext

const skillMd = (name: string, body = '') =>
  `---\nname: ${name}\ndescription: ${name} skill.\n---\n${body}`

async function writeSkill(name: string, body = '') {
  await mkdir(join(plugin, 'skills', name), { recursive: true })
  await writeFile(join(plugin, 'skills', name, 'SKILL.md'), skillMd(name, body))
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-plugin-skills-'))
  plugin = join(dir, 'plugin')
  await writeSkill('review', 'Then read ../handoff/SKILL.md.\n')
  await writeSkill('handoff')
  const homeDirectory = join(dir, 'home')
  await mkdir(join(homeDirectory, '.claude'), { recursive: true })
  context = {
    homeDirectory,
    orcaStateDirectory: join(dir, 'state'),
    destinationIdentity: 'global:test',
    hostIdentity: 'test',
    detectedProviders: ['claude']
  }
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const planned = async () =>
  (await resolvePluginSkills(plugin, [{ path: 'skills' }])).map((skill) => ({
    ...skill,
    pluginKey: 'local.acme',
    contentIdentity: 'v1'
  }))

describe('resolvePluginSkills', () => {
  it('reads a folder of skills and refuses links and names that differ from their folder', async () => {
    expect((await planned()).map((skill) => skill.name)).toEqual(['handoff', 'review'])
    await writeFile(join(dir, 'secret.txt'), 'secret')
    await symlink(join(dir, 'secret.txt'), join(plugin, 'skills', 'review', 'leak.txt'))
    await expect(planned()).rejects.toThrow(/not a regular file/)
    await rm(join(plugin, 'skills', 'review', 'leak.txt'))
    await writeFile(join(plugin, 'skills', 'review', 'SKILL.md'), skillMd('other'))
    await expect(planned()).rejects.toThrow(/must match its folder/)
  })
})

describe('placePluginSkills', () => {
  it('places skills under their own names and removes them once no plugin adds them', async () => {
    const shared = join(context.homeDirectory, '.agents', 'skills')
    const result = await placePluginSkills(await planned(), context)
    expect(result).toMatchObject({ placed: ['handoff', 'review'], conflicts: [], errors: [] })
    expect(await readFile(join(shared, 'review', 'SKILL.md'), 'utf8')).toContain('name: review')
    expect(await readdir(join(context.homeDirectory, '.claude', 'skills'))).toEqual(
      expect.arrayContaining(['handoff', 'review'])
    )
    expect((await placePluginSkills([], context, new Set(['local.acme']))).removed).toEqual([])
    expect((await placePluginSkills([], context)).removed.sort()).toEqual(['handoff', 'review'])
    expect(await readdir(shared)).toEqual([])
  })

  it('never replaces or removes a same-named skill Orca did not place', async () => {
    const mine = join(context.homeDirectory, '.agents', 'skills', 'review')
    await mkdir(mine, { recursive: true })
    await writeFile(join(mine, 'SKILL.md'), skillMd('review', 'Mine.\n'))
    const result = await placePluginSkills(await planned(), context)
    expect(result.placed).toEqual(['handoff'])
    expect(result.conflicts).toEqual([
      { pluginKey: 'local.acme', name: 'review', reason: 'a skill Orca did not place' }
    ])
    await placePluginSkills([], context)
    expect(await readFile(join(mine, 'SKILL.md'), 'utf8')).toBe(skillMd('review', 'Mine.\n'))
  })
})
