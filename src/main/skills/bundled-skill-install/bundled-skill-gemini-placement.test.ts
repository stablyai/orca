import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EDITED_TEXT,
  linkDirectory,
  makeSkillHome,
  NAME,
  NEW_TEXT,
  previewAndInstall,
  removeSkillHomes,
  serviceInput,
  snapshot,
  writeCopy
} from './testing/bundled-skill-home'
const geminiSkill = (home: string) => join(home, '.gemini', 'skills', NAME)

afterEach(removeSkillHomes)

// Gemini CLI loads ~/.gemini/skills and ~/.agents/skills and warns when both hold a skill name.
describe('Gemini CLI bundled skill placement', () => {
  it("leaves a user's edited ~/.gemini/skills folder alone", async () => {
    const home = await makeSkillHome()
    await writeCopy(home.shared, NEW_TEXT)
    await writeCopy(geminiSkill(home.home), EDITED_TEXT)
    await previewAndInstall(serviceInput(home, { agents: ['gemini'] }))
    expect(await snapshot(geminiSkill(home.home))).toBe(`dir[SKILL.md]:${EDITED_TEXT}`)
  })

  it("keeps a former copy that another agent's link points at", async () => {
    const home = await makeSkillHome()
    await writeCopy(home.shared, NEW_TEXT)
    await writeCopy(geminiSkill(home.home), NEW_TEXT)
    await mkdir(dirname(home.claude), { recursive: true })
    await linkDirectory(geminiSkill(home.home), home.claude)
    await previewAndInstall(serviceInput(home, { agents: ['claude'] }))
    expect(await snapshot(geminiSkill(home.home))).toBe(`dir[SKILL.md]:${NEW_TEXT}`)
  })
})
