import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findSkillFiles } from '../discovery/skill-root-file-walk'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-skill-staging-names-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function writeSkill(...segments: string[]): Promise<string> {
  const folder = join(directory, ...segments)
  await mkdir(folder, { recursive: true })
  const file = join(folder, 'SKILL.md')
  await writeFile(file, `---\nname: ${segments.at(-1)}\n---\n`)
  return file
}

describe('findSkillFiles with Codex plugin cache leftovers', () => {
  it('skips staged copies and keeps installed plugins with similar names', async () => {
    const cache = ['.codex', 'plugins', 'cache']
    const marketplace = [...cache, 'market']
    const staged = ['demo', '1.0.0', 'skills', 'staged']
    await writeSkill(...cache, 'plugin-install-abc123', ...staged)
    await writeSkill(...marketplace, 'plugin-install-abc123', ...staged)
    await writeSkill(...marketplace, '.plugin-install-dEf456', ...staged)
    await writeSkill(...marketplace, '.plugin-install-qwerty', ...staged)
    await writeSkill(...marketplace, 'plugin-backup-aB3xY1', ...staged)
    await writeSkill(...marketplace, '.plugin-backup-Zk20Q1', ...staged)
    await writeSkill(
      ...marketplace,
      '.remote-plugin-install-staging',
      '.plugin-install-Ghi789',
      'entry',
      '1.0.0',
      'skills',
      'staged'
    )
    const installed = [
      await writeSkill(...marketplace, 'Plugin-backup-abc123', '1.0.0', 'skills', 'capital'),
      await writeSkill(...marketplace, 'demo', '1.0.0', 'skills', 'plugin-install-helper'),
      await writeSkill(...marketplace, 'plugin-backup-abc12\u212A', '1.0.0', 'skills', 'kelvin'),
      await writeSkill(...marketplace, 'plugin-backup-helper', '1.0.0', 'skills', 'backup'),
      await writeSkill(...marketplace, 'plugin-install-guide', '1.0.0', 'skills', 'guide'),
      await writeSkill(...marketplace, 'plugin-install-helper', '1.0.0', 'skills', 'install')
    ]

    const files = await findSkillFiles(join(directory, ...cache), 9)

    expect(files.toSorted()).toEqual(installed)
  })

  it('keeps a folder named like a staging folder outside the Codex plugin cache', async () => {
    const file = await writeSkill('plugin-install-helper')

    expect(await findSkillFiles(directory, 4)).toEqual([file])
  })
})
