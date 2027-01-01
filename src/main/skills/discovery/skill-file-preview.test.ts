import { expect, it } from 'vitest'
import { previewSkillFile } from './skill-file-preview'

it('refuses WSL locations before resolving the discovered directory', async () => {
  for (const directoryPath of [
    String.raw`\\wsl.localhost\Example\home\demo`,
    String.raw`\\?\UNC\wsl$\Example\home\demo`
  ]) {
    const skill = { id: 'demo', directoryPath, skillFilePath: `${directoryPath}/SKILL.md` }
    expect(await previewSkillFile(skill)).toEqual({ content: null })
    expect(await previewSkillFile(skill, 'scripts/check.py')).toEqual({ content: null })
  }
})
