import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readlink, rename, rmdir, symlink, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { sameSkillPath } from './bot-skill-copy-tree'

const trimSlash = (value: string, platform: NodeJS.Platform) =>
  value.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '')

export async function createSkillLink(
  source: string,
  target: string,
  folder: string,
  entry: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  return symlink(source, target, platform === 'win32' ? 'junction' : 'dir').then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') {
        console.warn('[bots] a skill link could not be made', folder, entry, error.code)
      }
      return false
    }
  )
}

export async function linksTo(link: string, target: string, platform: NodeJS.Platform) {
  const raw = await readlink(link).catch(() => null)
  if (!raw) {
    return false
  }
  const clean = platform === 'win32' ? raw.replace(/^\\\\\?\\/, '') : raw
  return sameSkillPath(
    trimSlash(resolve(dirname(link), clean), platform),
    trimSlash(target, platform),
    platform
  )
}

async function migratePerSkillLinksDir(
  dir: string,
  skillsDir: string,
  folder: string,
  platform: NodeJS.Platform
): Promise<'linked' | 'preserved' | 'cleared'> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null)
  if (!entries) {
    return 'preserved'
  }
  for (const e of entries) {
    if (
      !e.isSymbolicLink() ||
      !(await linksTo(join(dir, e.name), join(skillsDir, e.name), platform))
    ) {
      return 'preserved'
    }
  }
  const staged = join(dirname(dir), `.skills.orca-link-${process.pid}-${randomUUID()}`)
  if (!(await createSkillLink(skillsDir, staged, folder, '.', platform))) {
    return 'preserved'
  }
  try {
    await Promise.all(entries.map((e) => unlink(join(dir, e.name))))
    await rmdir(dir)
    await rename(staged, dir)
    return 'linked'
  } catch {
    await unlink(staged).catch(() => {})
    return 'cleared'
  }
}

/** Links an agent skills folder directly to `skills/`, migrating per-skill link folders cleanly. */
export async function syncSkillsDirLink(
  home: string,
  realHome: string,
  folder: string,
  opts: { canLink: boolean; useCopies: boolean; keepReal: boolean; platform: NodeJS.Platform }
) {
  const { canLink, useCopies, keepReal, platform } = opts
  const segments = folder.split('/')
  const dir = join(realHome, ...segments)
  const skillsDir = join(realHome, BOT_OWN_SKILLS_FOLDER)
  const parent = await realFolderUnderRoot(home, realHome, segments.slice(0, -1))
  let state = parent === 'real' ? await realFolderUnderRoot(home, realHome, segments) : parent
  if (parent === 'real' && state === 'other' && (await linksTo(dir, skillsDir, platform))) {
    if (!useCopies) {
      return { state, linked: true }
    }
    return {
      state: await unlink(dir).then(
        () => 'missing' as const,
        () => state
      ),
      linked: false
    }
  }
  if (!canLink || useCopies) {
    return { state, linked: false }
  }
  if (state === 'real' && !keepReal) {
    const migrated = await migratePerSkillLinksDir(dir, skillsDir, folder, platform)
    if (migrated === 'linked') {
      return { state, linked: true }
    }
    if (migrated === 'cleared') {
      state = await realFolderUnderRoot(home, realHome, segments)
    }
    return { state, linked: false }
  }
  if (state === 'missing') {
    await mkdir(dirname(dir), { recursive: true })
    const created = await createSkillLink(skillsDir, dir, folder, '.', platform)
    const linked = created || (await linksTo(dir, skillsDir, platform))
    return {
      state: linked ? state : await realFolderUnderRoot(home, realHome, segments),
      linked
    }
  }
  return { state, linked: false }
}
