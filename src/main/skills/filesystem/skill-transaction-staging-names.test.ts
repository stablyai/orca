import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  isCodexPluginStagingEntryName,
  isSkillStagingEntryName
} from './skill-transaction-staging-names'
import { findSkillFiles } from '../discovery/skill-root-file-walk'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-skill-staging-names-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function writeSkill(...segments: string[]): Promise<void> {
  const folder = join(directory, ...segments)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), `---\nname: ${segments.at(-1)}\n---\n`)
}

describe('isCodexPluginStagingEntryName', () => {
  it('matches the staging folders Codex leaves in its plugin cache', () => {
    expect(isCodexPluginStagingEntryName('.plugin-install-abc123')).toBe(true)
    expect(isCodexPluginStagingEntryName('plugin-install-abc123')).toBe(true)
  })

  it('leaves real plugin folders and Orca staging names alone', () => {
    expect(isCodexPluginStagingEntryName('plugin-install')).toBe(false)
    expect(isCodexPluginStagingEntryName('my-plugin-install')).toBe(false)
    expect(isCodexPluginStagingEntryName('.foo.orca-123')).toBe(false)
    expect(isSkillStagingEntryName('.foo.orca-123')).toBe(true)
  })
})

describe('findSkillFiles with Codex plugin cache leftovers', () => {
  it('skips plugin-install staging folders directly under the Codex plugin cache', async () => {
    const cacheRoot = join(directory, '.codex', 'plugins', 'cache')
    await writeSkill('.codex', 'plugins', 'cache', 'plugin-install-abc123', 'skills', 'staged')
    await writeSkill('.codex', 'plugins', 'cache', '.plugin-install-def456', 'skills', 'staged-dot')
    await writeSkill('.codex', 'plugins', 'cache', 'real-plugin', 'skills', 'installed')

    const files = await findSkillFiles(cacheRoot, 6)

    expect(files).toEqual([join(cacheRoot, 'real-plugin', 'skills', 'installed', 'SKILL.md')])
  })

  it('keeps an installed plugin skill whose name starts with plugin-install-', async () => {
    const cacheRoot = join(directory, '.codex', 'plugins', 'cache')
    await writeSkill(
      '.codex',
      'plugins',
      'cache',
      'real-plugin',
      'skills',
      'plugin-install-guide'
    )

    const files = await findSkillFiles(cacheRoot, 6)

    expect(files).toEqual([
      join(cacheRoot, 'real-plugin', 'skills', 'plugin-install-guide', 'SKILL.md')
    ])
  })

  it('keeps a skill folder named like a staging folder outside the Codex plugin cache', async () => {
    await writeSkill('plugin-install-guide')

    const files = await findSkillFiles(directory, 6)

    expect(files).toEqual([join(directory, 'plugin-install-guide', 'SKILL.md')])
  })
})
