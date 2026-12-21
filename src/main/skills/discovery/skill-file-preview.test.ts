import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { stablePathId } from './skill-discovery-classification'
import { previewSkillFile } from './skill-file-preview'

it('only previews regular text within the discovered skill, even through nested links', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'skill-preview-')))
  try {
    const directoryPath = join(base, 'demo')
    const skillFilePath = join(directoryPath, 'SKILL.md')
    const skill = { directoryPath, skillFilePath, id: stablePathId(skillFilePath) }
    await mkdir(join(directoryPath, 'scripts'), { recursive: true })
    await writeFile(skillFilePath, '# Demo')
    await writeFile(join(directoryPath, 'scripts', 'check.py'), 'raise Exception()')
    await writeFile(join(base, 'outside'), 'private')
    await symlink(base, join(directoryPath, 'escape'), 'junction')
    expect(await previewSkillFile(skill)).toEqual({
      content: '# Demo',
      files: ['SKILL.md', 'scripts/check.py'],
      limited: false
    })
    expect((await previewSkillFile(skill, 'scripts/check.py')).content).toBe('raise Exception()')
    await writeFile(join(directoryPath, 'binary'), Buffer.from([0, 1]))
    await writeFile(join(directoryPath, 'large'), Buffer.alloc(1024 * 1024 + 1, 65))
    for (const path of [
      '../outside',
      '..\\outside',
      join(base, 'outside'),
      'escape/outside',
      'binary',
      'large',
      'SKILL.md:stream'
    ]) {
      expect((await previewSkillFile(skill, path)).content).toBeNull()
    }
    if (process.platform !== 'win32') {
      await symlink(join(base, 'outside'), join(directoryPath, 'link'))
      expect((await previewSkillFile(skill, 'link')).content).toBeNull()
    }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
