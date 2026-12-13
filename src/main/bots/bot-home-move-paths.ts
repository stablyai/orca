import { randomUUID } from 'node:crypto'
import { readdir, realpath, lstat, unlink, symlink, rename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import { BOT_AGENT_SKILLS_FOLDERS, BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { linkBotOwnSkills } from './bot-own-skills'
import { linksTo } from './bot-own-skills-dir-link'
import { recoverMovedSkillLinks } from './bot-home-move-skill-links'
import { sameSkillPath } from './bot-skill-copy-tree'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'

export {
  assertMovableToolsPath,
  prepareMovedBotToolCommands,
  rebaseMovedBotTools
} from './bot-home-move-tools'

async function replaceSkillLink(link: string, target: string): Promise<void> {
  const staged = `${link}.orca-home-move-${randomUUID()}`
  try {
    await symlink(target, staged, process.platform === 'win32' ? 'junction' : 'dir')
    await rename(staged, link).catch(async (error: NodeJS.ErrnoException) => {
      if (
        process.platform !== 'win32' ||
        !['EEXIST', 'EPERM', 'EACCES'].includes(error.code ?? '')
      ) {
        throw error
      }
      const backup = `${link}.orca-home-move-${randomUUID()}`
      // Windows cannot always replace an existing directory junction with rename.
      // Retain that junction until its staged replacement is installed.
      await rename(link, backup)
      try {
        await rename(staged, link)
      } catch (installError) {
        await rename(backup, link)
        throw installError
      }
      await unlink(backup)
    })
  } finally {
    await unlink(staged).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
    })
  }
}

/** Repair only Orca's links into this home's own skills; external and user-owned links stay. */
export async function rebaseMovedBotOwnSkills(home: string, previous: string): Promise<void> {
  const realHome = await realpath(home)
  const previousRealHome = join(dirname(realHome), basename(previous))
  const oldSkills = join(previous, BOT_OWN_SKILLS_FOLDER)
  const oldRealSkills = join(previousRealHome, BOT_OWN_SKILLS_FOLDER)
  const wasOwnedLink = async (link: string, entry = '') =>
    (await linksTo(link, join(oldRealSkills, entry), process.platform)) ||
    (oldSkills !== oldRealSkills && (await linksTo(link, join(oldSkills, entry), process.platform)))

  const repaired: { link: string; target: string }[] = []
  for (const folder of Object.values(BOT_AGENT_SKILLS_FOLDERS)) {
    const segments = folder.split('/')
    if ((await realFolderUnderRoot(home, realHome, segments.slice(0, -1))) !== 'real') {
      continue
    }
    const dir = join(realHome, folder)
    repaired.push(
      ...(await recoverMovedSkillLinks(
        dirname(dir),
        join(realHome, BOT_OWN_SKILLS_FOLDER),
        [oldSkills, oldRealSkills],
        basename(dir)
      ))
    )
    if (await wasOwnedLink(dir)) {
      const target = join(realHome, BOT_OWN_SKILLS_FOLDER)
      await replaceSkillLink(dir, target)
      repaired.push({ link: dir, target })
      continue
    }
    if ((await realFolderUnderRoot(home, realHome, segments)) !== 'real') {
      continue
    }
    repaired.push(
      ...(await recoverMovedSkillLinks(dir, join(realHome, BOT_OWN_SKILLS_FOLDER), [
        oldSkills,
        oldRealSkills
      ]))
    )
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const link = join(dir, entry.name)
      if (entry.isSymbolicLink() && (await wasOwnedLink(link, entry.name))) {
        const target = join(realHome, BOT_OWN_SKILLS_FOLDER, entry.name)
        repaired.push({ link, target })
        await replaceSkillLink(link, target)
      }
    }
  }
  const required: typeof repaired = []
  for (const repair of repaired) {
    if (!(await lstat(repair.target).then(() => false, isDefinitiveAbsence))) {
      required.push(repair)
    }
  }
  await linkBotOwnSkills(home)
  for (const folder of Object.values(BOT_AGENT_SKILLS_FOLDERS)) {
    const dir = join(realHome, folder)
    const segments = folder.split('/')
    if ((await realFolderUnderRoot(home, realHome, segments.slice(0, -1))) === 'real') {
      await recoverMovedSkillLinks(
        dirname(dir),
        join(realHome, BOT_OWN_SKILLS_FOLDER),
        [oldSkills, oldRealSkills],
        basename(dir)
      )
    }
    if ((await realFolderUnderRoot(home, realHome, segments)) === 'real') {
      await recoverMovedSkillLinks(dir, join(realHome, BOT_OWN_SKILLS_FOLDER), [
        oldSkills,
        oldRealSkills
      ])
    }
  }
  for (const { link, target } of required) {
    if (
      !(await linksTo(link, target, process.platform)) &&
      !sameSkillPath(await realpath(link).catch(() => null), target, process.platform)
    ) {
      throw new Error(
        'The moved bot’s skill link could not be restored. Retry or roll back the move.'
      )
    }
  }
}

export async function botHomeMovePathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}
