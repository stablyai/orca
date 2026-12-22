import { lstat, mkdir, readdir, readlink, realpath, rmdir, symlink, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { inspectPathState, normalizeSkillEntryKey, sameSkillPath } from './bot-skill-copy-tree'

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

export async function linksTo(
  link: string,
  target: string,
  platform: NodeJS.Platform,
  onUnreadable?: () => void
) {
  let raw: string | null = null
  try {
    raw = await readlink(link)
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (!isDefinitiveAbsence(error) && code !== 'EINVAL') {
      onUnreadable?.()
    }
    return false
  }
  const clean = platform === 'win32' ? raw.replace(/^\\\\\?\\/, '') : raw
  return sameSkillPath(
    trimSlash(resolve(dirname(link), clean), platform),
    trimSlash(target, platform),
    platform
  )
}

/** Whether `link` points at `source`, a skill in skills/ that may be a link itself. A link straight to
 *  the folder behind that one is the owner's, not Orca's. */
export async function linksToOwnSkill(
  link: string,
  source: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  return (
    sameSkillPath(await realpath(link).catch(() => null), source, platform) ||
    (await linksTo(link, source, platform))
  )
}

async function clearPerSkillLinksDir(dir: string, skillsDir: string, platform: NodeJS.Platform) {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const e of entries) {
      if (
        !e.isSymbolicLink() ||
        !(await linksTo(join(dir, e.name), join(skillsDir, e.name), platform))
      ) {
        return false
      }
    }
    await Promise.all(entries.map((e) => unlink(join(dir, e.name))))
    await rmdir(dir)
    return true
  } catch {
    return false
  }
}

/** Links an agent skills folder directly to `skills/`, migrating per-skill link folders cleanly. */
export async function syncSkillsDirLink(
  home: string,
  realHome: string,
  folder: string,
  opts: {
    canLink: boolean
    useCopies: boolean
    keepReal: boolean
    platform: NodeJS.Platform
    onIncomplete?: () => void
  }
) {
  const { canLink, useCopies, keepReal, platform, onIncomplete } = opts
  const segments = folder.split('/')
  const dir = join(realHome, ...segments)
  const skillsDir = join(realHome, BOT_OWN_SKILLS_FOLDER)
  const parent = await realFolderUnderRoot(home, realHome, segments.slice(0, -1))
  if (parent === 'real' && (await inspectPathState(dir)).state === 'unreadable') {
    onIncomplete?.()
    return { state: 'other' as const, linked: false }
  }
  let state = parent === 'real' ? await realFolderUnderRoot(home, realHome, segments) : parent
  if (
    parent === 'real' &&
    state === 'other' &&
    (await linksTo(dir, skillsDir, platform, onIncomplete))
  ) {
    if (!useCopies) {
      return { state, linked: true }
    }
    return {
      state: await unlink(dir).then(
        () => 'missing' as const,
        () => {
          onIncomplete?.()
          return state
        }
      ),
      linked: false
    }
  }
  if (!canLink || useCopies) {
    return { state, linked: false }
  }
  if (state === 'real' && !keepReal && (await clearPerSkillLinksDir(dir, skillsDir, platform))) {
    state = 'missing'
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

/** Removes the links `createSkillLink` made in `targetDir` whose skills/<entry> is gone. Only a link
 *  pointing at exactly that folder is Orca's; any other file, folder or link is left alone. */
export async function pruneDanglingSkillLinks(
  realHome: string,
  targetDir: string,
  folder: string,
  activeKeys: ReadonlySet<string>,
  platform: NodeJS.Platform,
  onIncomplete?: () => void
): Promise<void> {
  const entries = await readdir(targetDir, { withFileTypes: true }).catch((error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      onIncomplete?.()
    }
    return []
  })
  for (const entry of entries) {
    if (!entry.isSymbolicLink() || activeKeys.has(normalizeSkillEntryKey(entry.name, platform))) {
      continue
    }
    const target = join(targetDir, entry.name)
    const source = join(realHome, BOT_OWN_SKILLS_FOLDER, entry.name)
    if (!(await linksTo(target, source, platform, onIncomplete))) {
      continue
    }
    if (await lstat(source).then(() => false, isDefinitiveAbsence)) {
      await unlink(target).catch((error: NodeJS.ErrnoException) => {
        if (!isDefinitiveAbsence(error)) {
          onIncomplete?.()
        }
        console.warn(
          '[bots] a dangling skill link could not be removed',
          folder,
          entry.name,
          error.code
        )
      })
    }
  }
}
