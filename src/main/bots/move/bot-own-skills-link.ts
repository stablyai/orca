import { realpath } from 'node:fs/promises'
import { basename, join, posix } from 'node:path'
import { BOT_AGENT_SKILLS_FOLDERS, BOT_OWN_SKILLS_FOLDER } from '#shared/bots/sharing/bot-package'
import { botOwnSkillFolders } from '../skills/bot-own-skills'
import { linksTo } from '../skills/bot-own-skills-dir-link'

/** A link Orca keeps from an agent's folder to the bot's skills, or to one of them under its own name. It
 *  makes these again wherever the bot is (linkBotOwnSkills). */
export async function isOwnSkillsLink(home: string, path: string): Promise<boolean> {
  const folder = Object.values(BOT_AGENT_SKILLS_FOLDERS).find(
    (each) => path === each || posix.dirname(path) === each
  )
  if (!folder) {
    return false
  }
  if (path !== folder) {
    const own = (await botOwnSkillFolders(home)).map((skill) => basename(skill))
    if (!own.includes(posix.basename(path))) {
      return false
    }
  }
  const skills = join(BOT_OWN_SKILLS_FOLDER, path.slice(folder.length))
  const links = [home, await realpath(home)].map((each) =>
    linksTo(join(home, path), join(each, skills), process.platform)
  )
  return (await Promise.all(links)).includes(true)
}
