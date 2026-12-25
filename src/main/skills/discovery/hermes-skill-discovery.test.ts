import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isNativeChatSkillForAgent } from '../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { nativeSkillInstallFilesystem } from '../filesystem/skill-install-filesystem'
import { buildSkillDeletePlan } from '../skill-delete/skill-delete-plan'
import { buildSkillDeleteRootSet } from '../skill-delete/skill-delete-roots'
import { discoverSkills } from './skill-native-discovery'

describe('Hermes skill discovery', () => {
  let directory: string
  let homeDir: string
  let hermesRoot: string

  async function writeSkill(hermesHome: string, name: string): Promise<void> {
    const folder = join(hermesHome, 'skills', name)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n`)
  }

  async function hermesChatSkills(): Promise<string[]> {
    const result = await discoverSkills({ homeDir, cwd: join(directory, 'repo'), refresh: true })
    return result.skills
      .filter((skill) => isNativeChatSkillForAgent('hermes', skill, result))
      .map((skill) => skill.name)
  }

  async function deletePlacements(directoryPath: string): Promise<string[]> {
    const skillFilePath = join(directoryPath, 'SKILL.md')
    const { plan } = await buildSkillDeletePlan({
      request: {
        operationId: 'op',
        skills: [
          {
            id: 'skill',
            name: 'skill',
            directoryPath,
            skillFilePath,
            updatedAt: (await stat(skillFilePath)).mtimeMs
          }
        ]
      },
      target: { kind: 'native-host', cwd: undefined },
      repos: [],
      filesystem: nativeSkillInstallFilesystem,
      homeDir
    })
    return plan.skills[0].placements.map(({ path }) => path)
  }

  beforeEach(async () => {
    vi.stubEnv('LOCALAPPDATA', '')
    vi.stubEnv('HERMES_HOME', '')
    directory = await mkdtemp(join(tmpdir(), 'orca-hermes-skills-'))
    homeDir = join(directory, 'home')
    hermesRoot = join(homeDir, '.hermes')
    await writeSkill(hermesRoot, 'root-skill')
    await writeSkill(join(hermesRoot, 'profiles', 'work'), 'work-skill')
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(directory, { recursive: true, force: true })
  })

  it('lists the active profile and deletes from both it and the root', async () => {
    await writeFile(join(hermesRoot, 'active_profile'), 'Work\n')

    expect(await hermesChatSkills()).toEqual(['work-skill'])
    const { roots } = await buildSkillDeleteRootSet({
      target: { kind: 'native-host', cwd: undefined },
      repos: [],
      homeDir
    })
    expect(roots.filter((root) => root.owner === 'hermes').map((root) => root.path)).toEqual([
      join(hermesRoot, 'profiles', 'work', 'skills'),
      join(hermesRoot, 'skills')
    ])
  })

  it('deletes a root link to a shared skill while a profile is active', async () => {
    await writeFile(join(hermesRoot, 'active_profile'), 'work\n')
    await writeSkill(join(homeDir, '.agents'), 'foo')
    const shared = join(homeDir, '.agents', 'skills', 'foo')
    const link = join(hermesRoot, 'skills', 'foo')
    await symlink(shared, link, 'junction')

    expect((await deletePlacements(shared)).toSorted()).toEqual([shared, link])
  })

  it('deletes a skill once when the profile links its skills folder to the root', async () => {
    await writeFile(join(hermesRoot, 'active_profile'), 'work\n')
    const profileSkills = join(hermesRoot, 'profiles', 'work', 'skills')
    await rm(profileSkills, { recursive: true })
    await symlink(join(hermesRoot, 'skills'), profileSkills, 'junction')
    const skill = join(profileSkills, 'root-skill')

    expect(await deletePlacements(skill)).toEqual([skill])
  })

  it('keeps a HERMES_HOME that already names a profile', async () => {
    await writeFile(join(hermesRoot, 'active_profile'), 'work\n')
    const pinned = join(hermesRoot, 'profiles', 'pinned')
    await writeSkill(pinned, 'pinned-skill')
    vi.stubEnv('HERMES_HOME', pinned)

    expect(await hermesChatSkills()).toEqual(['pinned-skill'])
  })

  it.each(['default\n', '../work\n', 'missing-profile\n'])(
    'keeps the root for the marker %j',
    async (marker) => {
      await writeFile(join(hermesRoot, 'active_profile'), marker)

      expect(await hermesChatSkills()).toEqual(['root-skill'])
    }
  )

  // Creating a symlink needs extra rights on Windows.
  it.skipIf(process.platform === 'win32')(
    'keeps the root when the marker is unreadable',
    async () => {
      await symlink('active_profile', join(hermesRoot, 'active_profile'))

      expect(await hermesChatSkills()).toEqual(['root-skill'])
    }
  )
})
