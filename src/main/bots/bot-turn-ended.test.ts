import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { syncCopiedOwnSkillsAfterTurn } from './bot-turn-ended'

const dirs: string[] = []
const tempHome = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-turn-ended-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const antigravity = { id: 'bot-1', agent: 'antigravity' as const }

const skillDoc = (name: string, body: string): string =>
  `---\nname: ${name}\ndescription: Skill ${name}\n---\n${body}\n`

const writeSkill = (home: string, name: string, body: string): void => {
  const dir = join(home, 'skills', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), skillDoc(name, body))
}

describe('own-skill copies after a turn', () => {
  it('syncs a skill written during the turn into .agents/skills as a real copy', async () => {
    const home = tempHome()
    writeSkill(home, 'mine', '# Mine')

    await syncCopiedOwnSkillsAfterTurn(antigravity, undefined, home, 'win32')

    expect(readFileSync(join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'utf8')).toBe(
      skillDoc('mine', '# Mine')
    )
  })

  it('refreshes the copy when the turn edited the skill', async () => {
    const home = tempHome()
    writeSkill(home, 'mine', '# Before')
    await syncCopiedOwnSkillsAfterTurn(antigravity, undefined, home, 'win32')
    writeSkill(home, 'mine', '# After')

    await syncCopiedOwnSkillsAfterTurn(antigravity, undefined, home, 'win32')

    expect(readFileSync(join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'utf8')).toBe(
      skillDoc('mine', '# After')
    )
  })

  it('does nothing outside Windows Antigravity copy mode', async () => {
    const home = tempHome()
    writeSkill(home, 'mine', '# Mine')

    expect(syncCopiedOwnSkillsAfterTurn(antigravity, undefined, home, 'darwin')).toBeUndefined()
    expect(
      syncCopiedOwnSkillsAfterTurn(
        { id: 'bot-2', agent: 'claude' as const },
        undefined,
        home,
        'win32'
      )
    ).toBeUndefined()
    expect(existsSync(join(home, '.agents', 'skills', 'mine', 'SKILL.md'))).toBe(false)
  })
})
