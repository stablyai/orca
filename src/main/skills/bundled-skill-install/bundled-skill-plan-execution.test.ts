import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bundledSkillNudgeEntries } from '#shared/skills/bundled/bundled-skill-summary'

import {
  nativeBundledSkillFilesystem,
  type BundledSkillFilesystem
} from './bundled-skill-filesystem'
import { installBundledSkills, previewBundledSkillInstall } from './bundled-skill-installation'
import { localBundledSkillInput } from './bundled-skill-local-host'
import { discoverSkills } from '../discovery/skill-native-discovery'
import {
  linkDirectory,
  leftoverSiblings,
  makeSkillHome,
  NAME,
  NEW_SOURCE,
  NEW_TEXT,
  OLD_TEXT,
  previewAndInstall,
  removeSkillHomes,
  serviceInput,
  snapshot,
  writeCopy,
  type SkillHome
} from './testing/bundled-skill-home'

afterEach(async () => {
  vi.unstubAllEnvs()
  await removeSkillHomes()
})

async function npxShared(home: SkillHome, agents: ('claude' | 'cursor')[] = ['claude']) {
  await writeCopy(home.shared, OLD_TEXT)
  await mkdir(dirname(home.claude), { recursive: true })
  await linkDirectory(home.shared, home.claude)
  return serviceInput(home, { agents })
}

/** After crashAt, all writes fail, including rollback, to model a killed transaction. */
function crashingFilesystem(crashAt: number): BundledSkillFilesystem {
  let renames = 0
  let dead = false
  const die = () => {
    dead = true
    throw Object.assign(new Error('crashed'), { code: 'ECRASH' })
  }
  // Backup moves are swap steps too.
  const step = () => {
    renames += 1
    if (dead || renames >= crashAt) {
      die()
    }
  }
  const guard =
    <A extends unknown[]>(write: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      if (dead) {
        die()
      }
      await write(...args)
    }
  return {
    ...nativeBundledSkillFilesystem,
    writeFolder: guard(nativeBundledSkillFilesystem.writeFolder),
    ensureDirectory: guard(nativeBundledSkillFilesystem.ensureDirectory),
    remove: guard(nativeBundledSkillFilesystem.remove),
    createLink: guard(nativeBundledSkillFilesystem.createLink),
    rename: async (source, target) => {
      step()
      await nativeBundledSkillFilesystem.rename(source, target)
    }
  }
}

function sharedOp(plan: Awaited<ReturnType<typeof previewBundledSkillInstall>>) {
  const [op] = plan.skills[0].ops
  return { kind: op.kind, cleanup: op.cleanup.map((cleanup) => cleanup.action) }
}

async function crashThenRecover(home: SkillHome, crashAt: number, force: string[] = []) {
  const input = { ...(await npxShared(home)), force }
  const plan = await previewBundledSkillInstall(input)
  const crashed = await installBundledSkills(
    { ...input, filesystem: crashingFilesystem(crashAt) },
    plan.planDigest
  )
  expect(crashed.skills[0].ops[0].status).toBe('failed')
  return {
    input: { ...input, force: [] },
    recovery: await previewBundledSkillInstall({ ...input, force: [] })
  }
}

describe('interrupted swaps', () => {
  it('restores the old copy when the crash left the target missing', async () => {
    const home = await makeSkillHome()
    const { input, recovery } = await crashThenRecover(home, 2)
    expect(await snapshot(home.shared)).toBe('missing')
    expect(sharedOp(recovery)).toEqual({ kind: 'restore', cleanup: ['delete'] })
    await previewAndInstall(input)
    expect(await snapshot(home.shared)).toBe(`dir[SKILL.md]:${OLD_TEXT}`)
    expect(sharedOp(await previewBundledSkillInstall(input)).kind).toBe('update')
    await previewAndInstall(input)
    expect(await snapshot(home.shared)).toBe(`dir[SKILL.md]:${NEW_TEXT}`)
    expect(await leftoverSiblings(home.shared)).toEqual([])
  })

  it('deletes the released old copy once the new one is in', async () => {
    const home = await makeSkillHome()
    // The old copy is removed on the third step; inject failure in remove, not rename.
    const input = await npxShared(home)
    const plan = await previewBundledSkillInstall(input)
    const filesystem: BundledSkillFilesystem = {
      ...nativeBundledSkillFilesystem,
      remove: async () => {
        throw Object.assign(new Error('crashed'), { code: 'ECRASH' })
      }
    }
    await installBundledSkills({ ...input, filesystem }, plan.planDigest)
    expect(await snapshot(home.shared)).toBe(`dir[SKILL.md]:${NEW_TEXT}`)
    expect(sharedOp(await previewBundledSkillInstall(input))).toEqual({
      kind: 'keep',
      cleanup: ['delete']
    })
    await previewAndInstall(input)
    expect(await leftoverSiblings(home.shared)).toEqual([])
  })

  it('never loses the user’s copy when Replace dies after the backup move', async () => {
    const home = await makeSkillHome()
    await writeCopy(home.shared, `---\nname: ${NAME}\n---\nmine\n`)
    const input = serviceInput(home, { force: [home.shared] })
    const plan = await previewBundledSkillInstall(input)
    const result = await installBundledSkills(
      { ...input, filesystem: crashingFilesystem(2) },
      plan.planDigest
    )
    const backups = join(home.home, '.agents', '.orca-skill-backups')
    const [backup] = await readdir(backups)
    expect(result.skills[0].ops[0]).toMatchObject({
      status: 'failed',
      error: 'ECRASH',
      backupPath: join(backups, backup)
    })
    expect(await readFile(join(backups, backup, 'SKILL.md'), 'utf8')).toContain('mine')
    expect(sharedOp(await previewBundledSkillInstall({ ...input, force: [] }))).toEqual({
      kind: 'write',
      cleanup: ['delete']
    })
  })
})

describe('cross-drive backup refusal', () => {
  it('detects a write during publication and preserves it through refusal and a fresh recovery plan', async () => {
    const home = await makeSkillHome()
    await writeCopy(home.shared, OLD_TEXT)
    const backups = join(home.home, '.agents', '.orca-skill-backups')
    let oldPath = ''
    const filesystem: BundledSkillFilesystem = {
      ...nativeBundledSkillFilesystem,
      rename: async (source, target) => {
        if (dirname(target) === backups) {
          throw Object.assign(new Error('cross-device rename'), { code: 'EXDEV' })
        }
        if (source === home.shared) {
          oldPath = target
        } else if (source.includes('.orca-stage-') && target === home.shared) {
          await writeFile(join(oldPath, 'SKILL.md'), 'edited during publication\n')
        }
        return nativeBundledSkillFilesystem.rename(source, target)
      }
    }
    const input = serviceInput(home, { agents: ['claude'] })
    const plan = await previewBundledSkillInstall(input)
    const result = await installBundledSkills({ ...input, filesystem }, plan.planDigest)
    expect(result.skills[0].ops).toMatchObject([
      {
        path: home.shared,
        status: 'failed',
        error: 'EXDEV',
        contentApplied: true,
        strandedPath: oldPath,
        backupRefusal: { path: oldPath, source: 'moved-aside' }
      },
      { path: home.claude, status: 'done' }
    ])
    expect(await readFile(join(home.claude, 'SKILL.md'), 'utf8')).toBe(NEW_TEXT)
    expect(await readdir(join(home.home, '.agents', '.orca-skill-digests', NAME))).toEqual([
      plan.skills[0].digest
    ])
    expect(await readFile(join(oldPath, 'SKILL.md'), 'utf8')).toBe('edited during publication\n')
    expect(await readdir(backups)).toEqual([])

    const recovery = await previewBundledSkillInstall(input)
    expect(bundledSkillNudgeEntries(recovery)).toHaveLength(1)
    const refusedCleanup = await installBundledSkills({ ...input, filesystem }, recovery.planDigest)
    expect(refusedCleanup.skills[0].ops[0]).toEqual({
      path: home.shared,
      kind: 'keep',
      status: 'failed',
      error: 'EXDEV',
      currentConfirmed: true,
      backupRefusal: { path: oldPath, source: 'leftover' }
    })
    expect((await previewBundledSkillInstall(input)).planDigest).toBe(recovery.planDigest)
    await writeFile(join(oldPath, 'SKILL.md'), 'edited again\n')
    const stale = await installBundledSkills(input, recovery.planDigest)
    expect(stale.skills[0].status).toBe('changed')
    const { result: retried } = await previewAndInstall(input)
    expect(retried.skills[0].ops[0].status).toBe('done')
    const [backup] = await readdir(backups)
    expect(await readFile(join(backups, backup, 'SKILL.md'), 'utf8')).toBe('edited again\n')
  })
})

describe('a copy the skills updater installed from the main branch', () => {
  it('is not offered a downgrade until someone edits it', async () => {
    const home = await makeSkillHome()
    const published = `---\nname: ${NAME}\ndescription: Published\n---\n\nPublished body\n`
    const input = serviceInput(home, { agents: ['claude'], installedOnly: true })
    const planned = async (text: string) => {
      await writeCopy(home.shared, text)
      const plan = await previewBundledSkillInstall(input)
      return { reason: plan.skills[0].ops[0].reason, asks: bundledSkillNudgeEntries(plan).length }
    }
    const lock = (source: string) =>
      writeFile(
        home.lock,
        JSON.stringify({
          version: 3,
          skills: {
            [NAME]: {
              source,
              sourceType: 'github',
              skillPath: `skills/${NAME}/SKILL.md`,
              // From `git mktree` over a folder holding only `published`.
              skillFolderHash: '495709f940134162aa929a039a409c9bbc73fc96'
            }
          }
        })
      )
    expect(await planned(published)).toEqual({ reason: 'edited', asks: 1 })
    await lock('someone/orca-fork')
    expect(await planned(published)).toEqual({ reason: 'edited', asks: 1 })
    await lock('stablyai/orca')
    expect(await planned(published)).toEqual({ reason: 'other-build', asks: 0 })
    expect(await planned(published.replaceAll('\n', '\r\n'))).toEqual({
      reason: 'other-build',
      asks: 0
    })
    expect(await planned(`${published}mine\n`)).toEqual({ reason: 'edited', asks: 1 })
    await writeFile(home.lock, '{"skills":')
    expect(await planned(published)).toEqual({ reason: 'edited', asks: 1 })
  })
})

describe('the disk changing under a plan', () => {
  it('writes nothing when the folder changed after the preview', async () => {
    const home = await makeSkillHome()
    const input = await npxShared(home)
    const plan = await previewBundledSkillInstall(input)
    await writeFile(join(home.shared, 'SKILL.md'), 'edited meanwhile\n')
    const result = await installBundledSkills(input, plan.planDigest)
    expect(result.skills).toEqual([{ name: NAME, status: 'changed', ops: [] }])
    expect(await readFile(join(home.shared, 'SKILL.md'), 'utf8')).toBe('edited meanwhile\n')
  })

  it('backs up an old copy a racing writer changed instead of deleting it', async () => {
    const home = await makeSkillHome()
    const input = await npxShared(home)
    const plan = await previewBundledSkillInstall(input)
    const filesystem: BundledSkillFilesystem = {
      ...nativeBundledSkillFilesystem,
      rename: async (source, target) => {
        await nativeBundledSkillFilesystem.rename(source, target)
        if (target.includes('.orca-old-')) {
          await writeFile(join(target, 'SKILL.md'), 'raced\n')
        }
      }
    }
    const result = await installBundledSkills({ ...input, filesystem }, plan.planDigest)
    const backup = result.skills[0].ops[0].backupPath ?? ''
    expect(await readFile(join(backup, 'SKILL.md'), 'utf8')).toBe('raced\n')
    expect(await snapshot(home.shared)).toBe(`dir[SKILL.md]:${NEW_TEXT}`)
  })
})

describe('Hermes active profile and HERMES_HOME skill roots', () => {
  it('installs into the sticky active profile folder and matches discovery without duplicate roots', async () => {
    vi.stubEnv('HERMES_HOME', '')
    vi.stubEnv('LOCALAPPDATA', '')
    const home = await makeSkillHome()
    const profileHome = join(home.home, '.hermes', 'profiles', 'work')
    await mkdir(profileHome, { recursive: true })
    await writeFile(join(home.home, '.hermes', 'active_profile'), 'work\n')

    const input = await localBundledSkillInput({
      userDataPath: home.state,
      destination: { scope: 'global', homeDirectory: home.home },
      agents: ['hermes'],
      selection: { names: [NAME] }
    })
    await previewAndInstall({ ...input, sources: [NEW_SOURCE], lockTimeoutMs: 200 })

    const activeProfileSkill = join(profileHome, 'skills', NAME)
    expect(await readFile(join(activeProfileSkill, 'SKILL.md'), 'utf8')).toBe(NEW_TEXT)
    expect(await snapshot(join(home.home, '.hermes', 'skills', NAME))).toBe('missing')

    const discovered = await discoverSkills({
      homeDir: home.home,
      refresh: true,
      sourceKinds: ['home'],
      names: [NAME]
    })
    const hermesSources = discovered.sources.filter((source) => source.id === 'home-hermes')
    expect(hermesSources).toHaveLength(1)
    expect(hermesSources[0]?.path).toBe(join(profileHome, 'skills'))
    expect(discovered.skills[0]?.rootPaths).toContain(join(profileHome, 'skills'))
  })

  it('honors a valid HERMES_HOME and rejects HERMES_HOME pointing at the user home', async () => {
    vi.stubEnv('LOCALAPPDATA', '')
    const home = await makeSkillHome()
    const customHermes = join(home.root, 'custom-hermes')
    vi.stubEnv('HERMES_HOME', customHermes)

    const relocatedInput = await localBundledSkillInput({
      userDataPath: home.state,
      destination: { scope: 'global', homeDirectory: home.home },
      agents: ['hermes'],
      selection: { names: [NAME] }
    })
    await previewAndInstall({ ...relocatedInput, sources: [NEW_SOURCE], lockTimeoutMs: 200 })
    expect(await readFile(join(customHermes, 'skills', NAME, 'SKILL.md'), 'utf8')).toBe(NEW_TEXT)

    // Rejecting userHome as HERMES_HOME prevents writes directly under ~/skills.
    vi.stubEnv('HERMES_HOME', home.home)
    const fallbackInput = await localBundledSkillInput({
      userDataPath: home.state,
      destination: { scope: 'global', homeDirectory: home.home },
      agents: ['hermes'],
      selection: { names: [NAME] }
    })
    await previewAndInstall({ ...fallbackInput, sources: [NEW_SOURCE], lockTimeoutMs: 200 })
    expect(await snapshot(join(home.home, 'skills', NAME))).toBe('missing')
    expect(await readFile(join(home.home, '.hermes', 'skills', NAME, 'SKILL.md'), 'utf8')).toBe(
      NEW_TEXT
    )
  })
})
