import { createHash } from 'node:crypto'
import { mkdir, realpath, rm } from 'node:fs/promises'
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
  NEW_SOURCE,
  NEW_TEXT,
  OLD_TEXT,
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

/** Orca's released copy under the skill's former name in `root`, and sources that know that name. */
async function formerNameCopy(root: string) {
  const text = OLD_TEXT.replace(`name: ${NAME}`, 'name: former-skill')
  const former = join(root, 'former-skill')
  await writeCopy(former, text)
  const digest = createHash('sha256').update(text).digest('hex')
  const sources = [
    {
      ...NEW_SOURCE,
      aliases: ['former-skill'],
      releasedDigests: [...NEW_SOURCE.releasedDigests, digest]
    }
  ]
  return { former, sources }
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

  it('links a newly detected agent to the shared link without writing through it', async () => {
    const { home, library } = await externallyLinkedHome(NEW_TEXT)
    const input = serviceInput(home, { agents: ['claude', 'cursor'] })
    const plan = await previewBundledSkillInstall(input)
    expect(plan.skills[0].ops.map((op) => [op.path, op.kind, op.reason, op.linkTarget])).toEqual([
      [home.shared, 'keep', undefined, undefined],
      [home.claude, 'keep', undefined, undefined],
      [home.cursor, 'link', undefined, home.shared]
    ])
    expect(bundledSkillInstallAction(plan)).toEqual({ kind: 'run' })
    await installBundledSkills(input, plan.planDigest)
    expect(await snapshot(join(home.cursor, 'SKILL.md'))).toBe(`file:${NEW_TEXT}`)
    expect(await snapshot(library)).toBe(`dir[SKILL.md]:${NEW_TEXT}`)
    const next = await previewBundledSkillInstall(input)
    expect(next.skills[0].ops.map((op) => [op.path, op.kind, op.reason])).toEqual([
      [home.shared, 'keep', undefined],
      [home.claude, 'keep', undefined],
      [home.cursor, 'keep', undefined]
    ])
    expect(bundledSkillInstallAction(next)).toEqual({ kind: 'none' })
  })

  it("repairs Orca's agent link after the manager uninstalls the skill", async () => {
    const { home, library } = await externallyLinkedHome(NEW_TEXT)
    const input = serviceInput(home, { agents: ['claude', 'cursor'] })
    await installBundledSkills(input, (await previewBundledSkillInstall(input)).planDigest)
    for (const path of [library, home.shared, home.claude]) {
      await rm(path, { recursive: true })
    }
    const plan = await previewBundledSkillInstall(input)
    expect(plan.skills[0].ops.map((op) => [op.path, op.kind, op.reason])).toEqual([
      [home.shared, 'write', undefined],
      [home.claude, 'link', undefined],
      [home.cursor, 'keep', undefined]
    ])
    await installBundledSkills(input, plan.planDigest)
    expect(await snapshot(join(home.cursor, 'SKILL.md'))).toBe(`file:${NEW_TEXT}`)
    const next = await previewBundledSkillInstall(input)
    expect(next.skills[0].ops.map((op) => [op.path, op.kind])).toEqual([
      [home.shared, 'keep'],
      [home.claude, 'keep'],
      [home.cursor, 'keep']
    ])
    expect(bundledSkillInstallAction(next)).toEqual({ kind: 'none' })
  })

  it("follows the manager's shared link to a new library folder", async () => {
    const { home, library } = await externallyLinkedHome(NEW_TEXT)
    const input = serviceInput(home, { agents: ['claude', 'cursor'] })
    await installBundledSkills(input, (await previewBundledSkillInstall(input)).planDigest)
    const moved = join(home.root, 'library-2', 'test-skill')
    await writeCopy(moved, NEW_TEXT)
    for (const path of [library, home.shared, home.claude]) {
      await rm(path, { recursive: true })
    }
    await linkDirectory(moved, home.shared)
    await linkDirectory(moved, home.claude)
    const plan = await previewBundledSkillInstall(input)
    expect(plan.skills[0].ops.map((op) => [op.path, op.kind, op.previous])).toEqual([
      [home.shared, 'keep', undefined],
      [home.claude, 'keep', undefined],
      [home.cursor, 'keep', undefined]
    ])
    expect(bundledSkillInstallAction(plan)).toEqual({ kind: 'none' })
    expect(await realpath(home.cursor)).toBe(await realpath(moved))
  })

  it('updates only the installed copies, without adding a shared copy beside a linked agent', async () => {
    const home = await makeSkillHome()
    const library = join(home.root, 'library', 'test-skill')
    await writeCopy(library, NEW_TEXT)
    await mkdir(dirname(home.claude), { recursive: true })
    await linkDirectory(library, home.claude)
    await writeCopy(home.cursor, OLD_TEXT)
    const plan = await previewBundledSkillInstall(
      serviceInput(home, { agents: ['claude', 'cursor'], installedOnly: true })
    )
    expect(plan.skills[0].ops.map((op) => [op.path, op.kind])).toEqual([
      [home.claude, 'keep'],
      [home.cursor, 'update']
    ])
  })

  it('still offers Replace for links to an edited copy', async () => {
    const { home } = await externallyLinkedHome(`${NEW_TEXT}\nMy note\n`)
    const plan = await previewBundledSkillInstall(
      serviceInput(home, { agents: ['claude', 'codex'] })
    )
    expect(plan.skills[0].ops.map((op) => [op.path, op.kind, op.reason, op.replaceable])).toEqual([
      [home.shared, 'leave', 'other', true],
      [home.claude, 'leave', 'other', true]
    ])
    expect(bundledSkillInstallAction(plan)).toEqual({
      kind: 'replace',
      paths: [home.shared, home.claude]
    })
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

  it("retires Orca's stale Gemini copy beside a kept external link", async () => {
    const { home, library } = await externallyLinkedHome(NEW_TEXT)
    const gemini = join(home.home, '.gemini', 'skills', NAME)
    await writeCopy(gemini, OLD_TEXT)
    const input = serviceInput(home, { agents: ['claude'] })
    await autoUpdateInstalledBundledSkills({ ...input, names: [NAME] })
    expect(await snapshot(gemini)).toBe('missing')
    expect(await snapshot(join(home.shared, 'SKILL.md'))).toBe(`file:${NEW_TEXT}`)
    expect(await snapshot(library)).toBe(`dir[SKILL.md]:${NEW_TEXT}`)
    const plan = await previewBundledSkillInstall(input)
    expect(plan.skills[0].ops.map((op) => [op.path, op.kind, op.previous])).toEqual([
      [home.shared, 'keep', undefined],
      [home.claude, 'keep', undefined]
    ])
  })

  it("retires Orca's former-name copy beside a kept external link", async () => {
    const { home, library } = await externallyLinkedHome(NEW_TEXT)
    const { former, sources } = await formerNameCopy(dirname(home.claude))
    const input = { ...serviceInput(home, { agents: ['claude'] }), sources }
    await autoUpdateInstalledBundledSkills({ ...input, names: [NAME] })
    expect(await snapshot(former)).toBe('missing')
    expect(await snapshot(library)).toBe(`dir[SKILL.md]:${NEW_TEXT}`)
  })

  it("leaves Orca's former-name shared copy beside an external shared link in place", async () => {
    const { home, library } = await externallyLinkedHome(NEW_TEXT)
    const { former, sources } = await formerNameCopy(dirname(home.shared))
    const before = await snapshot(former)
    const input = { ...serviceInput(home, { agents: ['claude'] }), sources }
    await autoUpdateInstalledBundledSkills({ ...input, names: [NAME] })
    expect(await snapshot(former)).toBe(before)
    expect(await snapshot(library)).toBe(`dir[SKILL.md]:${NEW_TEXT}`)
    const next = await previewBundledSkillInstall(input)
    expect(next.skills[0].ops.map((op) => [op.path, op.kind, op.previous])).toEqual([
      [home.shared, 'keep', undefined],
      [home.claude, 'keep', undefined]
    ])
    expect(bundledSkillInstallAction(next)).toEqual({ kind: 'none' })
  })
})
