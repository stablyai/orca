import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WSL_AGENT_PROFILE_LIST_SCRIPT, parseWslAgentProfiles } from './list-wsl-agent-profiles'

const roots: string[] = []
// Developer profile homes would redirect the script away from the fixture.
const { HERMES_HOME: _h, CODEX_HOME: _c, PI_CONFIG_DIR: _p, ...inheritedEnv } = process.env

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-wsl-profiles-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function runListScript(
  agent: string,
  homeDir: string,
  overrides: { hermes?: string; codex?: string; pi?: string } = {}
): string {
  return execFileSync(
    'sh',
    [
      '-c',
      WSL_AGENT_PROFILE_LIST_SCRIPT,
      '--',
      agent,
      overrides.hermes ?? '',
      overrides.codex ?? '',
      overrides.pi ?? ''
    ],
    { encoding: 'utf8', env: { ...inheritedEnv, HOME: homeDir } }
  )
}

describe('WSL agent profile discovery', () => {
  it('keeps only valid names from the guest output', () => {
    expect(
      parseWslAgentProfiles(
        'hermes',
        [
          '__ORCA_AGENT_PROFILE__work',
          '__ORCA_AGENT_PROFILE__Bad Name',
          '__ORCA_AGENT_PROFILE__work',
          'noise',
          '__ORCA_AGENT_PROFILE__../escape'
        ].join('\n')
      )
    ).toEqual(['work'])
  })

  it.skipIf(process.platform === 'win32')(
    'lists live Hermes profiles in the guest home',
    async () => {
      const homeDir = await tempRoot()
      const home = join(homeDir, '.hermes')
      await mkdir(join(home, 'profiles', 'work'), { recursive: true })
      await writeFile(join(home, 'profiles', 'work', 'config.yaml'), '')
      await mkdir(join(home, 'profiles', 'gone'), { recursive: true })
      await writeFile(join(home, 'profiles', 'gone', 'config.yaml'), '')
      await mkdir(join(home, 'profiles', '.deleted'), { recursive: true })
      await writeFile(join(home, 'profiles', '.deleted', 'gone'), '')
      await mkdir(join(home, 'profiles', 'Bad Name'), { recursive: true })
      await writeFile(join(home, 'profiles', 'Bad Name', 'config.yaml'), '')

      expect(parseWslAgentProfiles('hermes', runListScript('hermes', homeDir))).toEqual(['work'])
    }
  )

  it.skipIf(process.platform === 'win32')(
    'lists OMP profile folders in the guest config home',
    async () => {
      const homeDir = await tempRoot()
      await mkdir(join(homeDir, 'custom', 'profiles', 'work'), { recursive: true })
      await mkdir(join(homeDir, 'custom', 'profiles', 'default'), { recursive: true })
      await mkdir(join(homeDir, 'custom', 'profiles', 'other\nwork'), { recursive: true })

      expect(parseWslAgentProfiles('omp', runListScript('omp', homeDir, { pi: 'custom' }))).toEqual(
        ['work']
      )
    }
  )

  it.skipIf(process.platform === 'win32')(
    'lists regular and linked Codex profile files in the guest home',
    async () => {
      const homeDir = await tempRoot()
      const codex = join(homeDir, 'codex-home')
      await mkdir(codex, { recursive: true })
      await writeFile(join(codex, 'local.config.toml'), '')
      await writeFile(join(codex, 'actual.toml'), '')
      await symlink(join(codex, 'actual.toml'), join(codex, 'linked.config.toml'))
      await mkdir(join(codex, 'folder.config.toml'))
      await symlink(join(codex, 'missing.toml'), join(codex, 'missing.config.toml'))
      await writeFile(join(codex, 'bad name.config.toml'), '')

      expect(parseWslAgentProfiles('codex', runListScript('codex', homeDir, { codex }))).toEqual([
        'linked',
        'local'
      ])
    }
  )
})
