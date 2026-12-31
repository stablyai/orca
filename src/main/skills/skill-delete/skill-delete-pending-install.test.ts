import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  nativeSkillInstallFilesystem,
  type SkillInstallFilesystem
} from '../filesystem/skill-install-filesystem'
import { installSharedSkill } from '../install/skill-installation'
import { createSkillPackageArchive } from '../package-archive/skill-package-creation'
import { readSkillInstallReceipt } from '../transaction-state/skill-install-provenance'
import { recoverPendingSkillTransactions } from '../transaction-state/skill-transaction-startup-recovery'
import { deleteSkills } from './skill-deletion'

const homes: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })))
})

async function fixture() {
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  const home = await mkdtemp(join(tmpdir(), 'orca-skill-delete-install-'))
  homes.push(home)
  const skillsRoot = join(home, '.agents', 'skills')
  await mkdir(skillsRoot, { recursive: true })
  return {
    home,
    skillsRoot,
    skill: join(skillsRoot, 'demo'),
    stateDirectory: join(home, 'skill-installs')
  }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

/** Stands in for a file another program holds open, as antivirus does on Windows. */
function filesystemKeeping(name: RegExp): SkillInstallFilesystem {
  return {
    ...nativeSkillInstallFilesystem,
    remove: async (path) => {
      if (name.test(path)) {
        throw new Error('EBUSY')
      }
      await nativeSkillInstallFilesystem.remove(path)
    }
  }
}

async function install(at: Fixture, versionId: string, filesystem?: SkillInstallFilesystem) {
  const sourceDirectory = join(at.home, versionId)
  await mkdir(sourceDirectory)
  await writeFile(
    join(sourceDirectory, 'SKILL.md'),
    `---\nname: demo\ndescription: Demo\n---\n\n${versionId}\n`
  )
  const archive = await createSkillPackageArchive({
    sourceDirectory,
    archivePath: join(at.home, `${versionId}.tar.gz`),
    packageId: 'package',
    versionId,
    createdAt: '2026-08-11T12:00:00.000Z'
  })
  return installSharedSkill({
    operationId: versionId,
    archivePath: archive.archivePath,
    homeDirectory: at.home,
    orcaStateDirectory: at.home,
    detectedProviders: ['claude'],
    scope: 'global',
    destinationIdentity: 'global:host',
    hostIdentity: 'host',
    ...(filesystem ? { filesystem } : {})
  })
}

async function deleteDemo(at: Fixture, filesystem = nativeSkillInstallFilesystem) {
  const skillFilePath = join(at.skill, 'SKILL.md')
  const { skills } = await deleteSkills({
    request: {
      operationId: 'delete',
      skills: [
        {
          id: 'demo',
          name: 'demo',
          directoryPath: at.skill,
          skillFilePath,
          updatedAt: (await stat(skillFilePath)).mtimeMs
        }
      ]
    },
    target: { kind: 'native-host', cwd: undefined },
    repos: [],
    filesystem,
    stateDirectory: at.stateDirectory,
    homeDir: at.home
  })
  return skills[0].status
}

it('keeps the record of a skill installed where an unfinished delete left its journal', async () => {
  const at = await fixture()
  await install(at, 'v1')
  expect(await deleteDemo(at, filesystemKeeping(/orca-skill-delete-/))).toBe('partial')
  await install(at, 'v2')

  await recoverPendingSkillTransactions(at.stateDirectory)

  expect(await readFile(join(at.skill, 'SKILL.md'), 'utf8')).toContain('v2')
  expect((await readSkillInstallReceipt(at.stateDirectory, at.skill))?.versionId).toBe('v2')
  expect(await readdir(at.skillsRoot)).toEqual(['demo'])
})

it('does not bring a deleted skill back from an unfinished update', async () => {
  const at = await fixture()
  await install(at, 'v1')
  await expect(
    install(at, 'v2', filesystemKeeping(/orca-(placement-staging|backup)-/))
  ).rejects.toThrow('EBUSY')
  expect(await readdir(join(at.stateDirectory, 'placement-journals'))).toHaveLength(1)
  expect(await readFile(join(at.skill, 'SKILL.md'), 'utf8')).toContain('v2')
  expect(await deleteDemo(at)).toBe('deleted')

  await recoverPendingSkillTransactions(at.stateDirectory)

  expect(await readdir(at.skillsRoot)).toEqual([])
  expect(await readSkillInstallReceipt(at.stateDirectory, at.skill)).toBeNull()
  expect((await install(at, 'v3')).status).toBe('installed')
})

it.each([
  { staging: 'edited', edit: true },
  { staging: 'unedited', edit: false }
])('keeps only user files in $staging leftover staging when deleting', async ({ edit }) => {
  const at = await fixture()
  await install(at, 'v1')
  await expect(
    install(at, 'v2', {
      ...nativeSkillInstallFilesystem,
      rename: async (from, to) => {
        if (/\.orca-(staging|backup)-/.test(from)) {
          throw new Error('EBUSY')
        }
        await nativeSkillInstallFilesystem.rename(from, to)
      }
    })
  ).rejects.toThrow('EBUSY')
  const leftovers = await readdir(at.skillsRoot)
  const staging = leftovers.find((name) => name.startsWith('.demo.orca-staging-'))!
  const backup = leftovers.find((name) => name.startsWith('.demo.orca-backup-'))!
  await cp(join(at.skillsRoot, backup), at.skill, { recursive: true })
  const notes = join(at.skillsRoot, staging, 'my-notes.md')
  if (edit) {
    await writeFile(notes, 'mine')
  }

  expect(await deleteDemo(at)).toBe('deleted')
  await recoverPendingSkillTransactions(at.stateDirectory)

  expect(await readdir(at.skillsRoot)).toEqual(edit ? [staging] : [])
  if (edit) {
    expect(await readFile(notes, 'utf8')).toBe('mine')
  }
  expect((await install(at, 'v3')).status).toBe('installed')
})
