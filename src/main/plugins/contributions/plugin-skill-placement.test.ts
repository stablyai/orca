import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import { resolvePluginSkills } from '../artifacts/plugin-skill-folder'
import { createSkillPackageArchive } from '../../skills/package-archive/skill-package-creation'
import { installSharedSkill } from '../../skills/install/skill-installation'
import { removeLocalSharedSkill } from '../../skills/managed-remove/skill-remove-transaction'
import {
  placePluginSkills,
  pluginSkillPackageId,
  reviewedSkillFiles,
  type PluginSkillPlacementContext
} from './plugin-skill-placement'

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

const planned = async () => {
  const digests = new Map<string, string>()
  await hashPluginTree(plugin, { fileDigests: digests })
  return (await resolvePluginSkills(plugin, [{ path: 'skills' }])).map((skill) => ({
    ...skill,
    pluginKey: 'local.acme',
    contentIdentity: 'v1',
    reviewedFiles: reviewedSkillFiles(digests, skill.path)
  }))
}

describe('resolvePluginSkills', () => {
  it('reads a folder of skills and refuses links and names that differ from their folder', async () => {
    expect((await planned()).map((skill) => skill.name)).toEqual(['handoff', 'review'])
    await writeFile(join(dir, 'secret.txt'), 'secret')
    await symlink(join(dir, 'secret.txt'), join(plugin, 'skills', 'review', 'leak.txt'))
    await expect(planned()).rejects.toThrow(/holds a link/)
    await rm(join(plugin, 'skills', 'review', 'leak.txt'))
    await writeFile(join(plugin, 'skills', 'review', 'SKILL.md'), skillMd('other'))
    await expect(planned()).rejects.toThrow(/must match its folder/)
  })

  it('refuses what Skill Sharing could not package, and folders a dev hash skips', async () => {
    await writeFile(join(plugin, 'skills', 'review', 'big.bin'), Buffer.alloc(4 * 1024 * 1024 + 1))
    await expect(planned()).rejects.toThrow(/a file over 4 MiB/)
    await rm(join(plugin, 'skills', 'review', 'big.bin'))
    await mkdir(join(plugin, 'skills', 'review', '.orca'))
    await expect(planned()).rejects.toThrow(/holds a \.orca folder/)
  })

  it('refuses a file path a skill package could not hold', async () => {
    const deep = join(plugin, 'skills', 'review', ...Array.from({ length: 16 }, (_, i) => `d${i}`))
    await mkdir(deep, { recursive: true })
    await writeFile(join(deep, 'notes.md'), 'deep')
    await expect(planned()).rejects.toThrow(/holds "d0\/.*\/d15\/notes\.md", which a skill can't/)
    await rm(join(deep, 'notes.md'))
    expect((await planned()).map((skill) => skill.name)).toEqual(['handoff', 'review'])
  })

  it('refuses a description longer than a skill package holds', async () => {
    const withDescription = (description: string) =>
      writeFile(
        join(plugin, 'skills', 'review', 'SKILL.md'),
        `---\nname: review\ndescription: ${description}\n---\n`
      )
    await withDescription('x'.repeat(4096))
    expect((await planned()).map((skill) => skill.name)).toEqual(['handoff', 'review'])
    await withDescription('x'.repeat(4097))
    await expect(planned()).rejects.toThrow(/description is over 4096 characters/)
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

  it('places only the bytes the approval check read', async () => {
    const skills = await planned()
    await writeFile(join(plugin, 'skills', 'review', 'SKILL.md'), skillMd('review', 'Changed.\n'))
    const result = await placePluginSkills(skills, context)
    expect(result.placed).toEqual(['handoff'])
    expect(result.errors).toEqual(['review: its files changed since they were reviewed'])
  })

  it('reports an agent folder it had to skip', async () => {
    const mine = join(context.homeDirectory, '.claude', 'skills', 'review')
    await mkdir(mine, { recursive: true })
    await writeFile(join(mine, 'SKILL.md'), skillMd('review', 'Mine.\n'))
    const result = await placePluginSkills(await planned(), context)
    expect(result.placed).toEqual(['handoff', 'review'])
    expect(result.conflicts).toEqual([
      expect.objectContaining({ pluginKey: 'local.acme', name: 'review' })
    ])
    expect(await readFile(join(mine, 'SKILL.md'), 'utf8')).toBe(skillMd('review', 'Mine.\n'))
  })

  it('checks ownership again under the installer and remover locks', async () => {
    const stateDirectory = join(context.orcaStateDirectory, 'skill-installs')
    await placePluginSkills(await planned(), context)
    const canonicalPath = join(context.homeDirectory, '.agents', 'skills', 'review')
    const removed = await removeLocalSharedSkill({
      operationId: 'remove',
      canonicalPath,
      stateDirectory,
      allowedProviderRoots: [],
      expectedReceiptPackageId: 'someone-else'
    })
    expect(removed.status).toBe('conflict')
    // An identical copy Orca did not place is adopted unless the caller requires its own receipt.
    const unowned = join(dir, 'unowned-home')
    await mkdir(join(unowned, '.agents', 'skills', 'handoff'), { recursive: true })
    await writeFile(join(unowned, '.agents', 'skills', 'handoff', 'SKILL.md'), skillMd('handoff'))
    const packageId = pluginSkillPackageId('local.acme')
    const created = await createSkillPackageArchive({
      sourceDirectory: join(plugin, 'skills', 'handoff'),
      archivePath: join(dir, 'handoff.tar.gz'),
      packageId,
      versionId: 'v1'
    })
    const installed = await installSharedSkill({
      operationId: 'install',
      archivePath: created.archivePath,
      scope: 'global',
      homeDirectory: unowned,
      orcaStateDirectory: join(dir, 'unowned-state'),
      detectedProviders: [],
      destinationIdentity: 'global:test',
      hostIdentity: 'test',
      expectedPackageId: packageId,
      requiredReceiptPackageId: packageId,
      conflictResolution: 'replace-unmodified'
    })
    expect(installed.status).toBe('conflict')
  })

  it('never replaces or removes a skill installed with a plugin-like package id', async () => {
    const packageId = pluginSkillPackageId('local.acme')
    const created = await createSkillPackageArchive({
      sourceDirectory: join(plugin, 'skills', 'review'),
      archivePath: join(dir, 'review.tar.gz'),
      packageId,
      versionId: 'user'
    })
    const installed = await installSharedSkill({
      operationId: 'install',
      archivePath: created.archivePath,
      scope: 'global',
      homeDirectory: context.homeDirectory,
      orcaStateDirectory: context.orcaStateDirectory,
      detectedProviders: [],
      destinationIdentity: 'global:test',
      hostIdentity: 'test',
      expectedPackageId: packageId
    })
    expect(installed.status).toBe('installed')
    const result = await placePluginSkills(await planned(), context)
    expect(result.placed).toEqual(['handoff'])
    expect(result.conflicts).toEqual([
      { pluginKey: 'local.acme', name: 'review', reason: 'another source installed it' }
    ])
    expect((await placePluginSkills([], context)).removed).toEqual(['handoff'])
    expect(await readdir(join(context.homeDirectory, '.agents', 'skills'))).toEqual(['review'])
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
