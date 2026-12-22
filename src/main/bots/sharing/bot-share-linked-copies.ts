// Antigravity on Windows skips links, so Orca copies a linked skill into .agents/skills: a real folder
// in the home whose files come from outside it. Share takes that folder for the link it came from.
import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../../shared/bots/bot-package'
import type { ScannedSkill } from '../bot-skill-projects'
import { within, type Home } from './bot-share-own-path'

async function isLink(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null))?.isSymbolicLink() === true
}

/** `skills` found in .agents/skills (`agentFolder`), where one under a linked skill's name gets the
 *  folder behind that link, which Share refuses as outside the home. Matched by name: a copy that was
 *  edited, or lost its record, looks like any other folder. */
export async function linkedCopiesAtTheirLink(
  home: Home,
  agentFolder: string,
  skills: ScannedSkill[]
): Promise<ScannedSkill[]> {
  if (process.platform !== 'win32') {
    return skills
  }
  const ownSkillsDir = join(home.real, BOT_OWN_SKILLS_FOLDER)
  const allLinked = await isLink(ownSkillsDir)
  // A skills/ link that can't be listed now may have held any of these names.
  const unknown = allLinked && (await readdir(ownSkillsDir).catch(() => null)) === null
  return Promise.all(
    skills.map(async (skill) => {
      if (!within(agentFolder, skill.folder)) {
        return skill
      }
      const [entry] = relative(agentFolder, skill.folder).split(sep)
      const own = join(ownSkillsDir, entry)
      const behind = await realpath(own).catch(() => null)
      const linked = unknown || (await isLink(own)) || (allLinked && behind !== null)
      // A link to this very folder makes it the original, not a copy.
      return linked && behind !== join(agentFolder, entry)
        ? { ...skill, folder: behind ?? own }
        : skill
    })
  )
}
