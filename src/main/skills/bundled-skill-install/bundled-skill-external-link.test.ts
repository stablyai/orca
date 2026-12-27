import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bundledSkillInstallAction } from '../../../shared/skills/bundled/bundled-skill-summary'
import {
  autoUpdateInstalledBundledSkills,
  installBundledSkills,
  previewBundledSkillInstall
} from './bundled-skill-installation'
import {
  linkDirectory,
  makeSkillHome,
  NAME,
  NEW_TEXT,
  removeSkillHomes,
  serviceInput,
  snapshot,
  writeCopy
} from './testing/bundled-skill-home'

afterEach(removeSkillHomes)

/** A skill manager's library copy, linked into the shared root and Claude's root. */
async function externallyLinkedHome(text: string) {
  const home = await makeSkillHome()
  const library = join(home.root, 'library', 'test-skill')
  await writeCopy(library, text)
  for (const path of [home.shared, home.claude]) {
    await mkdir(dirname(path), { recursive: true })
    await linkDirectory(library, path)
  }
  return { home, library }
}

describe('skill linked from an external library', () => {
  it('keeps links to a current copy and never writes through them', async () => {
    const { home, library } = await externallyLinkedHome(NEW_TEXT)
    const before = await Promise.all([home.shared, home.claude, library].map(snapshot))
    const input = serviceInput(home, { agents: ['claude', 'codex'] })
    for (const forced of [input, { ...input, force: 'all' as const }]) {
      const plan = await previewBundledSkillInstall(forced)
      expect(plan.skills[0].ops.map((op) => [op.path, op.kind])).toEqual([
        [home.shared, 'keep'],
        [home.claude, 'keep']
      ])
      expect(bundledSkillInstallAction(plan)).toEqual({ kind: 'none' })
      const result = await installBundledSkills(forced, plan.planDigest)
      expect(result.skills.map((skill) => skill.status)).toEqual(['ran'])
    }
    expect(await Promise.all([home.shared, home.claude, library].map(snapshot))).toEqual(before)
  })

  it('never retires a former placement the shared link resolves into', async () => {
    const home = await makeSkillHome()
    const gemini = join(home.home, '.gemini', 'skills', NAME)
    await writeCopy(gemini, NEW_TEXT)
    await mkdir(dirname(home.shared), { recursive: true })
    await linkDirectory(gemini, home.shared)
    const before = await Promise.all([home.shared, gemini].map(snapshot))
    const input = serviceInput(home, { agents: ['codex'] })
    await autoUpdateInstalledBundledSkills({ ...input, names: [NAME] })
    const plan = await previewBundledSkillInstall(input)
    expect(plan.skills[0].ops.map((op) => [op.path, op.kind, op.previous])).toEqual([
      [home.shared, 'keep', undefined]
    ])
    expect(await Promise.all([home.shared, gemini].map(snapshot))).toEqual(before)
  })
})
