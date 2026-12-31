// Removing a bot's tools from the host. A sign-in the agent's CLI keeps stays: it is one per name and
// address for the whole account, so it may be the owner's own.
import { rm } from 'node:fs/promises'
import { dropClaudeMirrorServers } from './bot-tools-claude'
import { changeBotToolServers } from './bot-tools-file'
import { hasBotToolsCli, type BotToolsHome } from './bot-tools-home'

export async function removeBotTool(cli: BotToolsHome, name: string): Promise<void> {
  await changeBotToolServers(cli.folder, (current) =>
    current.filter((server) => server.name !== name)
  )
  if (hasBotToolsCli(cli) && cli.agent === 'claude') {
    // One left behind goes at the bot's next sign-in.
    await dropClaudeMirrorServers(cli, (mirrored) => mirrored === name).catch(() => false)
  }
}

/** A deleted bot's Claude sign-in folder; its tool file goes with its home folder. */
export async function forgetBotTools(cli: BotToolsHome): Promise<void> {
  if (hasBotToolsCli(cli) && cli.agent === 'claude') {
    await dropClaudeMirrorServers(cli, () => true).catch(() => false)
  }
  await rm(cli.signInFolder, { recursive: true, force: true })
}
