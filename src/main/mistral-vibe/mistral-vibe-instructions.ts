import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  removeTreeKeepingLinkTargets,
  type AcpInstructionsDelivery
} from '../acp/launch/acp-instructions'
import { createSkillLink } from '../bots/skills/bot-own-skills-dir-link'

async function writeInstructionsFolder(
  directory: string,
  text: string,
  ownSkills: readonly string[]
): Promise<void> {
  if (text) {
    // Vibe tells the model that each AGENTS.md covers only its own folder.
    const content = `These instructions apply to the whole session, in every folder.\n\n${text}\n`
    await writeFile(join(directory, 'AGENTS.md'), content, { mode: 0o600 })
  }
  if (ownSkills.length === 0) {
    return
  }
  const skills = join(directory, '.agents', 'skills')
  await mkdir(skills, { recursive: true, mode: 0o700 })
  await Promise.all(
    ownSkills.map((folder) => {
      const name = basename(folder)
      return createSkillLink(folder, join(skills, name), skills, name, process.platform)
    })
  )
}

// Vibe rebuilds its system prompt at every start from each folder the session opens (checked live on
// 3.2.9), but skips the rules and skills of a workspace the user has not trusted, a bot's home
// included, so a bot's skills are linked here. It trusts this folder's hooks too, so none outlives
// its launch.
export const deliverMistralVibeInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  // A worker in a bot's home can have skills but no instructions.
  withoutText: true,
  launch: async ({ text, emptyFolder, ownSkills }) => {
    const skills = (await ownSkills?.()) ?? []
    if (!text && skills.length === 0) {
      return {}
    }
    const directory = await emptyFolder()
    const release = () => removeTreeKeepingLinkTargets(directory)
    try {
      await writeInstructionsFolder(directory, text, skills)
    } catch (error) {
      await release()
      throw error
    }
    return { directory, release }
  }
}
