// Where a bot's own skills are read from. On macOS and Linux skills/, and any skill in it, may be a link
// to a folder kept elsewhere: Orca reads through it and never writes behind it. Windows skips links.
import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { inspectPathState } from './bot-skill-copy-tree'

/** The real folder `path` is or links to; null for a file, or a link that dangles or loops. */
export async function resolveSkillFolder(
  path: string,
  onUnreadable?: () => void
): Promise<string | null> {
  try {
    const folder = await realpath(path)
    return (await stat(folder)).isDirectory() ? folder : null
  } catch (error) {
    if (!isDefinitiveAbsence(error) && errnoCodeOrUnknown(error) !== 'ELOOP') {
      onUnreadable?.()
    }
    return null
  }
}

/** skills/ in a bot's home: the real folder it is or links to, or why it has none. */
export type OwnSkillsDir =
  | { state: 'found'; folder: string; linked: boolean }
  | { state: 'missing' | 'other' | 'unreadable' }

export async function readOwnSkillsDir(
  realHome: string,
  platform: NodeJS.Platform
): Promise<OwnSkillsDir> {
  const path = join(realHome, BOT_OWN_SKILLS_FOLDER)
  const entry = await inspectPathState(path)
  if (entry.state !== 'present') {
    return { state: entry.state }
  }
  const linked = entry.stat.isSymbolicLink()
  if (platform === 'win32' && linked) {
    return { state: 'other' }
  }
  let state: 'other' | 'unreadable' = 'other'
  const folder = await resolveSkillFolder(path, () => {
    state = 'unreadable'
  })
  return folder ? { state: 'found', folder, linked } : { state }
}
