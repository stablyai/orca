import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isNativeChatSkillForAgent } from '../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { discoverSkills } from './skill-native-discovery'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-command-code-skills-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function writeSkill(root: string, name: string): Promise<void> {
  await mkdir(join(root, name), { recursive: true })
  await writeFile(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n`)
}

describe('Command Code skill discovery', () => {
  it('finds skills in its own global and project folders, not in another agent’s', async () => {
    const home = join(directory, 'home')
    const project = join(directory, 'project')
    await writeSkill(join(home, '.commandcode', 'skills'), 'cc-global')
    await writeSkill(join(project, '.commandcode', 'skills'), 'cc-project')
    await writeSkill(join(project, '.windsurf', 'skills'), 'unrelated')

    const result = await discoverSkills({ homeDir: home, cwd: project, repos: [] })
    const names = result.skills
      .filter((skill) => isNativeChatSkillForAgent('command-code', skill, result))
      .map((skill) => skill.name)
      .sort()

    expect(names).toEqual(['cc-global', 'cc-project'])
  })
})
