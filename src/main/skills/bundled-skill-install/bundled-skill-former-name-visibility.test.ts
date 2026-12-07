import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bundledSkillNudgeEntries } from '../../../shared/skills/bundled/bundled-skill-summary'
import { skillInstallReceiptPath } from '../transaction-state/skill-install-provenance'
import type { BundledSkillSource } from './bundled-skill-sources'
import {
  autoUpdateInstalledBundledSkills,
  previewBundledSkillInstall
} from './bundled-skill-installation'
import {
  linkDirectory,
  makeSkillHome,
  NAME,
  NEW_SOURCE,
  NEW_TEXT,
  removeSkillHomes,
  serviceInput,
  writeCopy
} from './testing/bundled-skill-home'

afterEach(removeSkillHomes)

const FORMER_NAME = 'former-test-skill'
const FORMER_TEXT = `---\nname: ${FORMER_NAME}\ndescription: Old\n---\n\nOld body\n`
const UNKNOWN_TEXT = `---\nname: ${FORMER_NAME}\ndescription: Mine\n---\n\nMy own body\n`
const SIDECAR = join('agents', 'openai.yaml')
const SIDECAR_TEXT = 'policy:\n  allow_implicit_invocation: false\n'
const RENAMED: BundledSkillSource = {
  ...NEW_SOURCE,
  aliases: [FORMER_NAME],
  releasedDigests: [
    ...NEW_SOURCE.releasedDigests,
    createHash('sha256').update(FORMER_TEXT).digest('hex')
  ]
}

/**
 * A SKILL.md-only current shared copy, an agent link into it, and an agent copy under the former
 * name holding `text` plus Codex's `agents/openai.yaml`. The canonical side is a clean keep.
 */
async function formerCopyBesideCleanKeep(text: string, installedOnly: boolean) {
  const home = await makeSkillHome()
  await writeCopy(home.shared, NEW_TEXT)
  await mkdir(dirname(home.claude), { recursive: true })
  await linkDirectory(home.shared, home.claude)
  const former = join(dirname(home.claude), FORMER_NAME)
  await writeCopy(former, text)
  await mkdir(join(former, 'agents'))
  await writeFile(join(former, SIDECAR), SIDECAR_TEXT)
  const input = { ...serviceInput(home, { installedOnly }), sources: [RENAMED] }
  const rows = async (force?: 'all') =>
    (await previewBundledSkillInstall({ ...input, ...(force ? { force } : {}) })).skills[0].ops.map(
      (op) => [op.path, op.kind, op.reason, op.replaceable]
    )
  return { home, former, input, rows }
}

describe('former-name copy beside a clean canonical keep', () => {
  it.each([
    ['installed-only', true],
    ['explicit', false]
  ])(
    "lists Orca's former text with extra files, outside Replace, through auto-update (%s plan)",
    async (_, installedOnly) => {
      const { home, former, input, rows } = await formerCopyBesideCleanKeep(
        FORMER_TEXT,
        installedOnly
      )
      const listed = [
        [home.shared, 'keep', undefined, undefined],
        [home.claude, 'keep', undefined, undefined],
        [former, 'leave', 'edited', undefined]
      ]
      expect(await rows()).toEqual(listed)
      // Force stays canonical-only: the former-name copy is never offered or taken for Replace.
      expect(await rows('all')).toEqual(listed)
      expect(
        bundledSkillNudgeEntries(await previewBundledSkillInstall(input)).map((e) => e.name)
      ).toEqual([NAME])

      await autoUpdateInstalledBundledSkills({ ...input, names: [NAME] })

      expect(await rows()).toEqual(listed)
      expect(await readFile(join(former, 'SKILL.md'), 'utf8')).toBe(FORMER_TEXT)
      expect(await readFile(join(former, SIDECAR), 'utf8')).toBe(SIDECAR_TEXT)
    }
  )

  it('keeps hiding a former-name copy holding unknown text', async () => {
    const { home, rows } = await formerCopyBesideCleanKeep(UNKNOWN_TEXT, true)

    expect(await rows()).toEqual([
      [home.shared, 'keep', undefined, undefined],
      [home.claude, 'keep', undefined, undefined]
    ])
  })

  it("keeps hiding a former-name copy holding Orca's text with a cloud receipt", async () => {
    const { home, former, rows } = await formerCopyBesideCleanKeep(FORMER_TEXT, true)
    const receipt = skillInstallReceiptPath(home.state, former)
    await mkdir(dirname(receipt), { recursive: true })
    await writeFile(receipt, '{}')

    expect(await rows()).toEqual([
      [home.shared, 'keep', undefined, undefined],
      [home.claude, 'keep', undefined, undefined]
    ])
  })
})
