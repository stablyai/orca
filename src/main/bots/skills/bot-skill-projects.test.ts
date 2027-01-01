import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { syncSkillLinks } from './bot-skill-links'
import { scanSkillProject } from './bot-skill-projects'

let root: string
let project: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-bot-skill-projects-'))
  project = join(root, 'project')
  await mkdir(project)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function writeSkill(relativeFolder: string, name: string): Promise<void> {
  const folder = join(project, relativeFolder)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\n`)
}

async function writeSkillFrontmatter(relativeFolder: string, lines: string[]): Promise<void> {
  const folder = join(project, relativeFolder)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), ['---', ...lines, '---', ''].join('\n'))
}

async function writeClaudeSkillsWithSyncedAccounts(): Promise<void> {
  await writeSkill('.claude/skills/own', 'own')
  await writeSkill('.claude/skills/synced/acc-A/pdf', 'pdf')
  await writeSkill('.claude/skills/synced/acc-B/pdf', 'pdf')
}

const dirLink = process.platform === 'win32' ? 'junction' : 'dir'

async function scannedNames(): Promise<string[]> {
  return ((await scanSkillProject(project))?.skills ?? []).map((skill) => skill.name)
}

describe('a linked project skill scan', () => {
  it("skips Claude's per-account synced copies in .claude/skills", async () => {
    await writeClaudeSkillsWithSyncedAccounts()
    expect(await scannedNames()).toEqual(['own'])
  })

  it('skips them when .agents is a link to .claude', async () => {
    await writeClaudeSkillsWithSyncedAccounts()
    await symlink(join(project, '.claude'), join(project, '.agents'), dirLink)
    expect(await scannedNames()).toEqual(['own'])
  })

  it('skips them when .agents/skills is a link to .claude/skills', async () => {
    await writeClaudeSkillsWithSyncedAccounts()
    await mkdir(join(project, '.agents'))
    await symlink(join(project, '.claude', 'skills'), join(project, '.agents', 'skills'), dirLink)
    expect(await scannedNames()).toEqual(['own'])
  })

  it('skips them when .claude is a link to a folder with another name', async () => {
    await writeSkill('../shared-claude/skills/own', 'own')
    await writeSkill('../shared-claude/skills/synced/acc-A/pdf', 'pdf')
    await writeSkill('../shared-claude/skills/synced/acc-B/pdf', 'pdf')
    await symlink(join(root, 'shared-claude'), join(project, '.claude'), dirLink)
    expect(await scannedNames()).toEqual(['own'])
  })

  it('skips them when .claude/skills/synced is a link to an outside cache', async () => {
    await writeSkill('.claude/skills/own', 'own')
    await writeSkill('../account-cache/acc-A/pdf', 'pdf')
    await writeSkill('../account-cache/acc-B/pdf', 'pdf')
    await symlink(
      join(root, 'account-cache'),
      join(project, '.claude', 'skills', 'synced'),
      dirLink
    )
    expect(await scannedNames()).toEqual(['own'])
  })

  it('keeps a skill under a real .agents/skills/synced folder', async () => {
    await writeSkill('.agents/skills/synced/x', 'x')
    expect(await scannedNames()).toEqual(['x'])
  })

  it('reads quoted frontmatter keys and a quoted manual-only flag', async () => {
    await writeSkillFrontmatter('.agents/skills/quote-build', [
      '"name": quote-build',
      "'description': Build docs",
      '"disable-model-invocation": true'
    ])
    const scanned = await scanSkillProject(project)
    expect(scanned?.skills).toHaveLength(1)
    expect(scanned?.skills[0]).toMatchObject({
      name: 'quote-build',
      description: 'Build docs',
      manualOnly: true
    })
  })

  it('reads quoted keys alongside bare keys in the same project', async () => {
    await writeSkillFrontmatter('.agents/skills/name-quoted', [
      '"name": name-quoted',
      'description: Name quoted docs'
    ])
    await writeSkillFrontmatter('.agents/skills/description-quoted', [
      'name: description-quoted',
      "'description': Description quoted docs"
    ])
    await writeSkillFrontmatter('.agents/skills/bare', ['name: bare', 'description: Bare docs'])
    const skills = (await scanSkillProject(project))?.skills ?? []
    expect(
      skills.map(({ name, description, manualOnly }) => ({ name, description, manualOnly }))
    ).toEqual([
      { name: 'bare', description: 'Bare docs', manualOnly: undefined },
      { name: 'description-quoted', description: 'Description quoted docs', manualOnly: undefined },
      { name: 'name-quoted', description: 'Name quoted docs', manualOnly: undefined }
    ])
  })
})

it('links the other skills when one fails, and drops an unlinked one without touching any files', async () => {
  const skills = join(root, 'skills')
  await mkdir(join(skills, 'taken'), { recursive: true })
  await writeFile(join(skills, 'taken', 'mine.txt'), 'kept')
  await writeSkill('.', 'linked')
  await symlink(project, join(skills, 'unlinked'), dirLink)
  const target = await realpath(project)
  const failures = await syncSkillLinks(
    skills,
    new Map([
      ['taken', target],
      ['later', target]
    ])
  )
  expect(failures).toHaveLength(1)
  expect((await readdir(skills)).sort()).toEqual(['later', 'taken'])
  expect(await realpath(join(skills, 'later'))).toBe(target)
  expect(await readdir(join(skills, 'taken'))).toEqual(['mine.txt'])
  expect(await readdir(target)).toEqual(['SKILL.md'])
})
