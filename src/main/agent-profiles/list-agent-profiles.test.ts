import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listAgentProfiles } from './list-agent-profiles'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-agent-profiles-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('host agent profile discovery', () => {
  it('lists live Hermes profiles and ignores invalid or deleted folders', async () => {
    const homeDir = await tempRoot()
    const home = join(homeDir, '.hermes')
    await mkdir(join(home, 'profiles', 'work'), { recursive: true })
    await writeFile(join(home, 'profiles', 'work', 'config.yaml'), '')
    await mkdir(join(home, 'profiles', 'Bad Name'), { recursive: true })
    await writeFile(join(home, 'profiles', 'Bad Name', 'config.yaml'), '')
    await mkdir(join(home, 'profiles', 'gone'), { recursive: true })
    await writeFile(join(home, 'profiles', 'gone', 'config.yaml'), '')
    await mkdir(join(home, 'profiles', '.deleted'), { recursive: true })
    await writeFile(join(home, 'profiles', '.deleted', 'gone'), '')

    await expect(
      listAgentProfiles('hermes', { env: {}, homeDir, platform: 'linux' })
    ).resolves.toEqual(['work'])
  })

  it('lists OMP profile folders under its config home', async () => {
    const homeDir = await tempRoot()
    await mkdir(join(homeDir, '.omp', 'profiles', 'work'), { recursive: true })
    await mkdir(join(homeDir, '.omp', 'profiles', 'Bad!'), { recursive: true })
    await mkdir(join(homeDir, '.omp', 'profiles', 'default'), { recursive: true })

    await expect(
      listAgentProfiles('omp', { env: {}, homeDir, platform: 'linux' })
    ).resolves.toEqual(['work'])
  })

  it('lists Codex profile files from the default or explicit home', async () => {
    const homeDir = await tempRoot()
    const codex = join(homeDir, '.codex')
    const other = join(homeDir, 'codex-work')
    await mkdir(codex, { recursive: true })
    await mkdir(other, { recursive: true })
    await writeFile(join(codex, 'work.config.toml'), '')
    await writeFile(join(other, 'other.config.toml'), '')
    await mkdir(join(codex, 'folder.config.toml'))
    await writeFile(join(codex, 'bad name.config.toml'), '')

    await expect(
      listAgentProfiles('codex', { env: {}, homeDir, platform: 'linux' })
    ).resolves.toEqual(['work'])
    await expect(
      listAgentProfiles('codex', { env: {}, homeDir, platform: 'linux', codexHome: other })
    ).resolves.toEqual(['other'])
  })

  // Windows symlinks need Developer Mode or elevation.
  it.skipIf(process.platform === 'win32')(
    'follows Codex profile symlinks to regular files',
    async () => {
      const homeDir = await tempRoot()
      const codex = join(homeDir, '.codex')
      const other = join(homeDir, 'codex-work')
      await mkdir(codex, { recursive: true })
      await mkdir(other, { recursive: true })
      await writeFile(join(other, 'linked.config.toml'), '')
      await symlink(join(other, 'linked.config.toml'), join(codex, 'linked.config.toml'))
      await symlink(join(other, 'missing.config.toml'), join(codex, 'missing.config.toml'))

      await expect(
        listAgentProfiles('codex', { env: {}, homeDir, platform: 'linux' })
      ).resolves.toEqual(['linked'])
    }
  )
})
