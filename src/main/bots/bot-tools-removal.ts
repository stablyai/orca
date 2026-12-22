// Removing a bot's tools from the host: the tools file entry goes, and the agent CLI's own
// sign-in for it is signed out unless another bot on the same account still uses it.
import { access, rm } from 'node:fs/promises'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { BotToolServer } from '../../shared/bot-tools'
import { assertBotHomePresent } from './bot-home'
import { claudeUnmirrorArgs } from './bot-tools-claude'
import { changeBotToolServers, readBotToolServers } from './bot-tools-file'
import { isRequestedBotTool } from './bot-tools-path'
import {
  hasBotToolsCli,
  runBotToolsCli,
  type BotToolsCli,
  type BotToolsHome
} from './bot-tools-host'

const credentialOf = (server: BotToolServer): string | undefined =>
  'url' in server ? server.credential : undefined

/** Both CLIs keep one sign-in per account by name and URL, so another bot's same tool uses it too. */
async function signInShared(cli: BotToolsCli, server: BotToolServer | undefined): Promise<boolean> {
  if (!server || !('url' in server)) {
    return false
  }
  const others = await Promise.all(cli.otherBotFolders.map((folder) => readBotToolServers(folder)))
  return others.some((servers) =>
    servers.some(
      (other) => other.name === server.name && 'url' in other && other.url === server.url
    )
  )
}

async function signOut(home: BotToolsHome, name: string, server: BotToolServer | undefined) {
  // Relayed (saved values or Orca's own sign-in): the CLI never signed in; removal revokes Orca's.
  // Another agent has no CLI Orca signed it in through.
  if ((server && 'url' in server && server.credential) || !hasBotToolsCli(home)) {
    return
  }
  const cli = home
  const keepSignIn = await signInShared(cli, server)
  if (cli.agent === 'claude') {
    if (
      await access(cli.signInFolder).then(
        () => true,
        () => false
      )
    ) {
      // Signing out while Claude still knows the server drops its stored token.
      if (!keepSignIn) {
        await runBotToolsCli(cli, ['mcp', 'logout', name], cli.signInFolder).catch(() => null)
      }
      await runBotToolsCli(cli, claudeUnmirrorArgs(name), cli.signInFolder).catch(() => null)
    }
  } else if (server && 'url' in server && !keepSignIn) {
    // Codex keeps a sign-in by name and URL, so a later tool of the same name would reuse it.
    const config = `mcp_servers.${name}.url=${JSON.stringify(server.url)}`
    await runBotToolsCli(cli, ['mcp', 'logout', name, '-c', config]).catch(() => null)
  }
}

/**
 * Removes the tool `id` names (`toolGone` when none), else the one named `name`. Answers the name the
 * write removed, null when it removed nothing, so sign-in cleanup only ever follows a removal.
 */
export async function removeBotTool(
  cli: BotToolsHome,
  name: string,
  id?: string
): Promise<string | null> {
  // Before the sign-out, which a refused removal could not undo.
  await assertBotHomePresent(cli.folder)
  // By id, the tool a sign-in just renamed, and never another that took its old name since.
  const target = (server: BotToolServer): boolean =>
    isRequestedBotTool({ name: server.name, credential: credentialOf(server) }, name, id)
  const server = (await readBotToolServers(cli.folder)).find(target)
  if (id && !server) {
    throw new BotFailureError('toolGone')
  }
  // A tool with an id is relayed, so its sign-out never runs a CLI by a name it may have lost.
  await signOut(cli, server?.name ?? name, server)
  let removed: string | undefined
  await changeBotToolServers(cli.folder, (current) => {
    removed = current.find(target)?.name
    if (id && removed === undefined) {
      throw new BotFailureError('toolGone')
    }
    return current.filter((other) => !target(other))
  })
  return removed ?? null
}

/** A deleted bot's sign-ins and Claude sign-in folder; its tool file goes with its home folder. */
export async function forgetBotTools(cli: BotToolsHome): Promise<void> {
  for (const server of await readBotToolServers(cli.folder)) {
    await signOut(cli, server.name, server)
  }
  await rm(cli.signInFolder, { recursive: true, force: true })
}
