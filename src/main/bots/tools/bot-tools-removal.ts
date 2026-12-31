// Removing a bot's tools from the host. A sign-in the agent's CLI keeps stays: it is one per name and
// address for the whole account, so it may be the owner's own.
import { rm } from 'node:fs/promises'
import { dropClaudeMirrorServers } from './bot-tools-claude'
import { changeBotToolServers } from './bot-tools-file'
import { hasBotToolsCli, type BotToolsHome } from './bot-tools-home'

/** The tool is off the bot; only an old copy stays in Claude's config. */
export class BotToolCopyLeftError extends Error {}

export async function removeBotTool(cli: BotToolsHome, name: string): Promise<void> {
  await changeBotToolServers(cli.folder, (current) =>
    current.filter((server) => server.name !== name)
  )
  if (hasBotToolsCli(cli) && cli.agent === 'claude') {
    await dropClaudeMirrorServers(cli, (mirrored) => mirrored === name).catch((cause: unknown) => {
      throw new BotToolCopyLeftError(
        `${name} was removed, but Orca couldn't take its copy out of Claude Code's config file. Make sure that file can be changed, then add ${name} again and remove it.`,
        { cause }
      )
    })
  }
}

/** A deleted bot's Claude sign-in folder; its tool file goes with its home folder. */
export async function forgetBotTools(cli: BotToolsHome): Promise<void> {
  try {
    if (hasBotToolsCli(cli) && cli.agent === 'claude') {
      await dropClaudeMirrorServers(cli, () => true)
    }
  } finally {
    await rm(cli.signInFolder, { recursive: true, force: true })
  }
}
