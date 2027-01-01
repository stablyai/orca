// Removing a bot's tools from the host: the tools file entry goes, and the agent CLI's own
// sign-in for it is signed out unless another bot on the same account still uses it.
import { access, rm } from 'node:fs/promises'
import type { BotToolServer } from '#shared/bot-tools'
import { assertBotHomePresent } from '../workspaces/bot-home'
import { claudeUnmirrorArgs } from './bot-tools-claude'
import { assertBotToolsWritable, changeBotToolServers, readBotToolServers } from './bot-tools-file'
import {
  hasBotToolsCli,
  runBotToolsCli,
  type BotToolsCli,
  type BotToolsHome
} from './bot-tools-host'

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

async function signOut(
  home: BotToolsHome,
  name: string,
  server: BotToolServer | undefined,
  endSignIns?: () => Promise<void>
) {
  // Relayed (saved values or Orca's own sign-in): the CLI never signed in; removal revokes Orca's.
  // Another agent has no CLI Orca signed it in through.
  if ((server && 'url' in server && server.credential) || !hasBotToolsCli(home)) {
    return
  }
  const cli = home
  let keepSignIn = await signInShared(cli, server)
  if (endSignIns) {
    // What can refuse the removal comes before a sign-in ends.
    if (server) {
      await assertBotToolsWritable(cli.folder)
    }
    await endSignIns()
    // Another bot may have got the tool meanwhile; a file broken by now leaves the earlier answer.
    keepSignIn = await signInShared(cli, server).catch(() => keepSignIn)
  }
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
    // Without a keyring only "file" deletes the stored sign-in; it still clears a keyring first.
    const store = 'mcp_oauth_credentials_store="file"'
    await runBotToolsCli(cli, ['mcp', 'logout', name, '-c', config, '-c', store]).catch(() => null)
  }
}

/** `endSignIns` runs once nothing refuses, so a sign-in finishing later can't put its token back. */
export async function removeBotTool(
  cli: BotToolsHome,
  name: string,
  endSignIns?: () => Promise<void>
): Promise<void> {
  // Before the sign-out, which a refused removal could not undo.
  await assertBotHomePresent(cli.folder)
  const servers = await readBotToolServers(cli.folder)
  await signOut(
    cli,
    name,
    servers.find((server) => server.name === name),
    endSignIns
  )
  await changeBotToolServers(cli.folder, (current) =>
    current.filter((server) => server.name !== name)
  )
}

/** A deleted bot's sign-ins and Claude sign-in folder; its tool file goes with its home folder. */
export async function forgetBotTools(
  cli: BotToolsHome,
  servers?: readonly BotToolServer[]
): Promise<void> {
  for (const server of servers ?? (await readBotToolServers(cli.folder))) {
    await signOut(cli, server.name, server)
  }
  await rm(cli.signInFolder, { recursive: true, force: true })
}
