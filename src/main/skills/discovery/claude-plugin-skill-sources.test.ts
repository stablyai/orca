import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discoverSkills } from './skill-native-discovery'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-claude-plugins-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})

async function createPluginSkill(
  installPath: string,
  skillFolder: string,
  skillName: string,
  manifestName?: string
): Promise<void> {
  await mkdir(join(installPath, 'skills', skillFolder), { recursive: true })
  await writeFile(
    join(installPath, 'skills', skillFolder, 'SKILL.md'),
    `---\nname: ${skillName}\ndescription: Skill from ${skillFolder}\n---\n`
  )
  if (manifestName) {
    await mkdir(join(installPath, '.claude-plugin'), { recursive: true })
    await writeFile(
      join(installPath, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: manifestName })
    )
  }
}

async function writeEnabledPlugin(
  configDir: string,
  pluginId: string,
  skillName: string
): Promise<void> {
  const installPath = join(configDir, 'plugins', 'cache', skillName)
  await createPluginSkill(installPath, skillName, skillName)
  await writeFile(
    join(configDir, 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { [pluginId]: [{ scope: 'user', installPath }] } })
  )
  await writeFile(
    join(configDir, 'settings.json'),
    JSON.stringify({ enabledPlugins: { [pluginId]: true } })
  )
}

describe('Claude plugin skill discovery', () => {
  it('discovers user-scoped enabled Claude plugin skills when cwd is omitted', async () => {
    const homeDir = join(directory, 'home')
    const workspaceDir = join(directory, 'workspace')
    const userInstall = join(homeDir, '.claude', 'plugins', 'cache', 'pstack', '1.0.0')
    const disabledInstall = join(homeDir, '.claude', 'plugins', 'cache', 'off', '1.0.0')
    const projectInstall = join(homeDir, '.claude', 'plugins', 'cache', 'proj', '1.0.0')

    await createPluginSkill(userInstall, 'poteto-mode', 'poteto-mode', 'pstack-manifest')
    await createPluginSkill(disabledInstall, 'off-skill', 'off-skill')
    await createPluginSkill(projectInstall, 'proj-skill', 'proj-skill')

    await writeFile(
      join(homeDir, '.claude', 'settings.json'),
      JSON.stringify({
        enabledPlugins: {
          'pstack@cursor-plugins': true,
          'off@cursor-plugins': false,
          'proj@cursor-plugins': true
        }
      })
    )
    await writeFile(
      join(homeDir, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        plugins: {
          'pstack@cursor-plugins': [{ scope: 'user', installPath: userInstall }],
          'off@cursor-plugins': [{ scope: 'user', installPath: disabledInstall }],
          'proj@cursor-plugins': [
            { scope: 'project', installPath: projectInstall, projectPath: workspaceDir }
          ]
        }
      })
    )

    const result = await discoverSkills({
      homeDir,
      repos: [],
      refresh: true
    })

    const pluginSkills = result.skills.filter((skill) => skill.sourceKind === 'plugin')
    expect(pluginSkills.map((skill) => skill.name)).toEqual(['poteto-mode'])
    expect(pluginSkills[0]?.pluginName).toBe('pstack-manifest')

    const claudeSources = result.sources.filter(
      (source) => source.sourceKind === 'plugin' && source.owner === 'claude'
    )
    expect(claudeSources).toHaveLength(1)
    expect(claudeSources[0]).toMatchObject({
      exists: true,
      labelCode: 'skillSourceClaudePlugin',
      labelParams: { plugin: 'pstack' }
    })

    const homeOnly = await discoverSkills({
      homeDir,
      repos: [],
      sourceKinds: ['home'],
      refresh: true
    })
    expect(homeOnly.skills.filter((skill) => skill.sourceKind === 'plugin')).toEqual([])
  })

  it('includes matching project-scoped Claude plugin skills when cwd is provided', async () => {
    const homeDir = join(directory, 'home')
    const workspaceDir = join(directory, 'workspace')
    const otherDir = join(directory, 'other-workspace')
    const projectInstall = join(homeDir, '.claude', 'plugins', 'cache', 'proj', '1.0.0')
    const otherInstall = join(homeDir, '.claude', 'plugins', 'cache', 'other', '1.0.0')

    await createPluginSkill(projectInstall, 'proj-skill', 'proj-skill')
    await createPluginSkill(otherInstall, 'other-skill', 'other-skill')

    await mkdir(join(workspaceDir, '.claude'), { recursive: true })
    await writeFile(
      join(homeDir, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: {} })
    )
    await writeFile(
      join(workspaceDir, '.claude', 'settings.local.json'),
      JSON.stringify({
        enabledPlugins: {
          'proj@cursor-plugins': true,
          'other@cursor-plugins': true
        }
      })
    )
    await writeFile(
      join(homeDir, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        plugins: {
          'proj@cursor-plugins': [
            { scope: 'project', installPath: projectInstall, projectPath: workspaceDir }
          ],
          'other@cursor-plugins': [
            { scope: 'project', installPath: otherInstall, projectPath: otherDir }
          ]
        }
      })
    )

    const result = await discoverSkills({
      homeDir,
      cwd: workspaceDir,
      repos: [],
      refresh: true
    })

    expect(
      result.skills.filter((skill) => skill.sourceKind === 'plugin').map((skill) => skill.name)
    ).toEqual(['proj-skill'])
  })

  it('reads plugins from the relocated Claude config dir instead of ~/.claude', async () => {
    const homeDir = join(directory, 'home')
    const workConfigDir = join(directory, 'claude-work')
    await writeEnabledPlugin(join(homeDir, '.claude'), 'default-plug@market', 'default-skill')
    await writeEnabledPlugin(workConfigDir, 'work-plug@market', 'work-skill')

    const result = await discoverSkills({
      homeDir,
      repos: [],
      refresh: true,
      sourceKinds: ['plugin'],
      providerRootOverrides: { claude: join(workConfigDir, 'skills') }
    })

    expect(result.skills.map((skill) => skill.name)).toEqual(['work-skill'])
  })

  it('honors CLAUDE_CONFIG_DIR when no provider root overrides are passed', async () => {
    const homeDir = join(directory, 'home')
    const envConfigDir = join(directory, 'claude-env')
    await writeEnabledPlugin(join(homeDir, '.claude'), 'default-plug@market', 'default-skill')
    await writeEnabledPlugin(envConfigDir, 'env-plug@market', 'env-skill')
    vi.stubEnv('CLAUDE_CONFIG_DIR', envConfigDir)

    const result = await discoverSkills({
      homeDir,
      repos: [],
      refresh: true,
      sourceKinds: ['plugin']
    })

    expect(result.skills.map((skill) => skill.name)).toEqual(['env-skill'])
  })
})
