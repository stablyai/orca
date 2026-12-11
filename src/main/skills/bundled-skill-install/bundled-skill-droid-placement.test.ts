import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createNativeSkillSlotAlias } from '../filesystem/skill-native-alias'
import { previewBundledSkillInstall } from './bundled-skill-installation'
import {
  EDITED_TEXT,
  makeSkillHome,
  NAME,
  NEW_TEXT,
  previewAndInstall,
  removeSkillHomes,
  serviceInput,
  snapshot,
  writeCopy
} from './testing/bundled-skill-home'

const droidSkill = (root: string) => join(root, '.factory', 'skills', NAME)

afterEach(removeSkillHomes)

describe('Droid bundled skill placement', () => {
  it("retires Orca's former <repo>/.factory/skills link on a project install", async () => {
    const home = await makeSkillHome()
    const workspace = join(home.root, 'repo')
    const shared = join(workspace, '.agents', 'skills', NAME)
    await writeCopy(shared, NEW_TEXT)
    await createNativeSkillSlotAlias(shared, droidSkill(workspace))
    await writeCopy(join(workspace, '.factory', 'skills', 'my-skill'), EDITED_TEXT)
    const input = serviceInput(home, { agents: ['droid'], workspaceDirectory: workspace })

    await previewAndInstall(input)
    expect(await snapshot(shared)).toBe(`dir[SKILL.md]:${NEW_TEXT}`)
    expect(await snapshot(droidSkill(workspace))).toBe('missing')
    expect(await snapshot(join(workspace, '.factory', 'skills', 'my-skill'))).toBe(
      `dir[SKILL.md]:${EDITED_TEXT}`
    )
    const again = await previewBundledSkillInstall(input)
    expect(again.skills[0].ops.flatMap((op) => op.previous ?? [])).toEqual([])

    // An edited copy under the old name is the user's, so it stays.
    await writeCopy(droidSkill(workspace), EDITED_TEXT)
    await previewAndInstall(input)
    expect(await snapshot(droidSkill(workspace))).toBe(`dir[SKILL.md]:${EDITED_TEXT}`)
  })
})
