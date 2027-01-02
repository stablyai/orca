// Removing a bot's tools from the host: the tools file entry goes, and the agent CLI's own
// sign-in for it is signed out unless another bot on the same account still uses it.
import { access, rm } from 'node:fs/promises'
import type { BotToolServer } from '#shared/bot-tools'
import { isFileMissing } from '#shared/errors/errno-code'
import { isAgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { assertBotHomePresent } from '../workspaces/bot-home'
import { claudeUnmirrorArgs } from './bot-tools-claude'
import { changeBotToolEntries, readBotToolServers } from './bot-tools-file'
import {
  hasBotToolsCli,
  runBotToolsCli,
  type BotToolsCli,
  type BotToolsHome
} from './bot-tools-host'

/** The CLI may still hold the sign-in of `tool`. Exported for the bot's row, which names that tool. */
export class BotToolSignOutError extends Error {
  constructor(
    readonly tool: string,
    cause?: unknown
  ) {
    super(`Signing out of the tool ${tool} failed.`, { cause })
  }
}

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

// Relayed (saved values or Orca's own sign-in): the CLI never signed in; removal revokes Orca's.
const isRelayed = (server: BotToolServer | undefined) =>
  server !== undefined && 'url' in server && server.credential !== undefined

/** Only once nobody tries the sign-out again: for one that Claude doesn't know it would pass for done. */
async function unmirror(home: BotToolsHome, name: string, server: BotToolServer | undefined) {
  if (hasBotToolsCli(home) && home.agent === 'claude' && !isRelayed(server)) {
    await runBotToolsCli(home, claudeUnmirrorArgs(name), home.signInFolder).catch(() => null)
  }
}

async function signOut(
  home: BotToolsHome,
  name: string,
  server: BotToolServer | undefined,
  mustSucceed = false
) {
  // Another agent has no CLI Orca signed it in through.
  if (isRelayed(server) || !hasBotToolsCli(home)) {
    return
  }
  const cli = home
  const keepSignIn = await signInShared(cli, server)
  const logOut = async (args: string[], cwd?: string) => {
    const ended = await runBotToolsCli(cli, ['mcp', 'logout', name, ...args], cwd).catch(
      (error: unknown) => {
        // What isn't installed can't use the sign-in either.
        if (mustSucceed && !isFileMissing(error)) {
          throw new BotToolSignOutError(name, error)
        }
      }
    )
    // Both exit with 0 where nobody had signed in. Claude no longer knows a tool it was signed out of before.
    const isOut =
      ended?.code === 0 || /No MCP server named/.test(`${ended?.stdout}${ended?.stderr}`)
    if (mustSucceed && ended && (ended.timedOut || !isOut)) {
      throw new BotToolSignOutError(name)
    }
  }
  if (cli.agent === 'claude') {
    const hasFolder = await access(cli.signInFolder).then(
      () => true,
      (error: unknown) => {
        if (mustSucceed && !isFileMissing(error)) {
          throw new BotToolSignOutError(name, error)
        }
        return false
      }
    )
    // Signing out while Claude still knows the server drops its stored token.
    if (hasFolder && !keepSignIn) {
      await logOut([], cli.signInFolder)
    }
  } else if (server && 'url' in server && !keepSignIn) {
    // Codex keeps a sign-in by name and URL, so a later tool of the same name would reuse it.
    const config = `mcp_servers.${name}.url=${JSON.stringify(server.url)}`
    // Without a keyring only "file" deletes the stored sign-in; it still clears a keyring first.
    const store = 'mcp_oauth_credentials_store="file"'
    await logOut(['-c', config, '-c', store])
  }
}

export async function removeBotTool(cli: BotToolsHome, name: string): Promise<void> {
  // Before the sign-out, which a refused removal could not undo.
  await assertBotHomePresent(cli.folder)
  const servers = await readBotToolServers(cli.folder)
  const server = servers.find((each) => each.name === name)
  await signOut(cli, name, server)
  await keepBotTools(cli.folder, (each) => each.name !== name)
  await unmirror(cli, name, server)
}

/** The other entries go, with what is saved for them. */
export async function keepBotTools(
  folder: string,
  isKept: (server: BotToolServer) => boolean,
  evenHeld = false
): Promise<void> {
  await assertBotHomePresent(folder)
  await changeBotToolEntries(
    folder,
    (current) => current.flatMap(({ server }) => (isKept(server) ? [{ server }] : [])),
    { evenHeld }
  )
}

/** A bot's sign-ins and Claude sign-in folder; the entries stay. `mustSucceed`: it throws where a sign-in of the
 *  CLI's couldn't be ended. */
export async function forgetBotTools(
  folder: string,
  home: () => Promise<BotToolsHome>,
  servers?: readonly BotToolServer[],
  mustSucceed = false
): Promise<void> {
  const all = servers ?? (await readBotToolServers(folder))
  const byCli = all.filter((server) => 'url' in server && !server.credential)
  const cli = await home().catch((error: unknown) => {
    const isMissing = isAgentSessionPreSpawnError(error) && error.reason === 'cliMissing'
    if (mustSucceed && (!byCli[0] || isMissing)) {
      return null
    }
    throw mustSucceed && byCli[0] ? new BotToolSignOutError(byCli[0].name, error) : error
  })
  if (!cli) {
    return
  }
  for (const server of all) {
    await signOut(cli, server.name, server, mustSucceed && byCli.includes(server))
  }
  for (const server of all) {
    await unmirror(cli, server.name, server)
  }
  await rm(cli.signInFolder, { recursive: true, force: true })
}
