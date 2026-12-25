import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'

const gate = vi.hoisted((): { checked: string[] } => ({ checked: [] }))

vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wslDistroForPath: (path: string) => (path.includes('wsl.localhost') ? 'Ubuntu' : null),
  // Each check is one `wsl --list --running` once the 15 s running lease has lapsed.
  blockedWslDistroForPath: async (path: string) => {
    gate.checked.push(path)
    return { distro: 'Ubuntu', state: 'stopped' }
  }
}))

import { buildSkillDiscoverySources } from './skill-discovery-sources'
import { discoverSkills } from './skill-native-discovery'
import { withHermesActiveProfile } from './skill-relocated-home-roots'

const bridgeRepo: Repo = {
  id: 'bridge',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-skill-wsl-gate-'))
  gate.checked = []
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function scan(sourceKinds: ['home'] | ['repo']) {
  return discoverSkills({
    homeDir: join(directory, 'home'),
    cwd: join(directory, 'cwd'),
    repos: [bridgeRepo],
    sourceKinds,
    refresh: true
  })
}

describe('skill discovery with a project on a stopped WSL distro', () => {
  it('does not ask the distro gate for a home-only scan', async () => {
    await scan(['home'])
    expect(gate.checked).toEqual([])
  })

  it('still reports the project roots unavailable when repo skills are asked for', async () => {
    const result = await scan(['repo'])
    expect(gate.checked.length).toBeGreaterThan(0)
    expect(
      result.sources.some(
        (source) => source.path.includes('wsl.localhost') && source.skippedReason === 'unavailable'
      )
    ).toBe(true)
  })
})

describe('skill discovery with the Claude config dir on a stopped WSL distro', () => {
  async function scanRelocatedClaudePlugins(readStoppedWslRootsFor?: 'all') {
    const configDir = join(directory, 'wsl.localhost', 'Ubuntu', 'home', 'me', '.claude-work')
    // A host-side install would surface its skill if the stopped config dir's metadata were read.
    const installPath = join(directory, 'plugin-cache', 'work')
    await mkdir(join(installPath, 'skills', 'work-skill'), { recursive: true })
    await writeFile(
      join(installPath, 'skills', 'work-skill', 'SKILL.md'),
      '---\nname: work-skill\ndescription: Work skill\n---\n'
    )
    await mkdir(join(configDir, 'plugins'), { recursive: true })
    await writeFile(
      join(configDir, 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: { 'work@market': [{ scope: 'user', installPath }] } })
    )
    await writeFile(
      join(configDir, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'work@market': true } })
    )
    const result = await discoverSkills({
      homeDir: join(directory, 'home'),
      repos: [],
      sourceKinds: ['plugin'],
      providerRootOverrides: { claude: join(configDir, 'skills') },
      refresh: true,
      ...(readStoppedWslRootsFor ? { readStoppedWslRootsFor } : {})
    })
    return { configDir, result }
  }

  it('holds Claude plugin metadata back and reports it unavailable', async () => {
    const { configDir, result } = await scanRelocatedClaudePlugins()
    expect(gate.checked).toContain(configDir)
    expect(result.skills).toEqual([])
    expect(result.sources).toContainEqual(
      expect.objectContaining({ path: configDir, skippedReason: 'unavailable' })
    )
  })

  it('reads the relocated plugins when the act may read stopped distros', async () => {
    const { result } = await scanRelocatedClaudePlugins('all')
    expect(gate.checked).toEqual([])
    expect(result.skills.map((skill) => skill.name)).toEqual(['work-skill'])
  })
})

describe('skill discovery with HERMES_HOME on a stopped WSL distro', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('does not read the profile marker there', async () => {
    const hermesHome = join(directory, 'wsl.localhost', 'Ubuntu', 'home', 'me', '.hermes')
    await mkdir(join(hermesHome, 'profiles', 'work'), { recursive: true })
    await writeFile(join(hermesHome, 'active_profile'), 'work\n')
    vi.stubEnv('HERMES_HOME', hermesHome)

    const [readable] = await withHermesActiveProfile(
      buildSkillDiscoverySources({ includeCwd: false }).filter((root) => root.owner === 'hermes')
    )

    expect(readable.path).toBe(join(hermesHome, 'skills'))
  })
})
