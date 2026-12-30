// Removing a bot's tools from the host: the tools file entry goes, and the agent CLI's own
// sign-in for it is signed out unless another bot on the same account still uses it.
import { access, rm } from 'node:fs/promises'
import type { BotToolServer, BotToolSignInLeft } from '#shared/bot-tools'
import { isRecord } from '#shared/validation/record'
import { assertBotHomePresent } from '../workspaces/bot-home'
import { claudeMayKnowServer, claudeUnmirrorArgs } from './bot-tools-claude'
import { changeBotToolServers, readBotToolServers } from './bot-tools-file'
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

/** False when the CLI refused, timed out or didn't start. */
function runs(cli: BotToolsCli, args: readonly string[], cwd?: string): Promise<boolean> {
  return runBotToolsCli(cli, args, cwd).then(
    ({ code, timedOut }) => code === 0 && !timedOut,
    () => false
  )
}

const codexServerUrl = (name: string, url: string): string =>
  `mcp_servers.${name}.url=${JSON.stringify(url)}`

// The removal's reply waits for this, and a phone gives the whole call 30 seconds.
const SIGN_IN_CHECK_TIMEOUT_MS = 5_000

/** Codex also fails a logout with nothing stored where there is no keyring, so its list decides. */
async function codexMayBeSignedIn(cli: BotToolsCli, name: string, url: string): Promise<boolean> {
  try {
    const config = codexServerUrl(name, url)
    const { stdout, timedOut } = await runBotToolsCli(
      cli,
      ['mcp', 'list', '--json', '-c', config],
      cli.folder,
      SIGN_IN_CHECK_TIMEOUT_MS
    )
    if (timedOut) {
      return true
    }
    const listed: unknown = JSON.parse(stdout)
    const entry: unknown = Array.isArray(listed)
      ? listed.find((server: unknown) => isRecord(server) && server.name === name)
      : undefined
    const status = isRecord(entry) ? entry.auth_status : undefined
    return status !== 'not_logged_in' && status !== 'unsupported'
  } catch {
    return true
  }
}

/** False when the CLI had to sign out and did not say it had. */
async function signOut(
  home: BotToolsHome,
  name: string,
  server: BotToolServer | undefined
): Promise<boolean> {
  // Relayed (saved values or Orca's own sign-in): the CLI never signed in; removal revokes Orca's.
  // Another agent has no CLI Orca signed it in through.
  if ((server && 'url' in server && server.credential) || !hasBotToolsCli(home)) {
    return true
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
      // Claude refuses a name it was never given, which had nothing to sign out of.
      const known = await claudeMayKnowServer(cli.accountHome, cli.signInFolder, name)
      // Signing out while Claude still knows the server drops its stored token.
      const signedOut =
        keepSignIn || (await runs(cli, ['mcp', 'logout', name], cli.signInFolder)) || !known
      await runs(cli, claudeUnmirrorArgs(name), cli.signInFolder)
      return signedOut
    }
  } else if (server && 'url' in server && !keepSignIn) {
    // Codex keeps a sign-in by name and URL, so a later tool of the same name would reuse it.
    return runs(cli, ['mcp', 'logout', name, '-c', codexServerUrl(name, server.url)])
  }
  return true
}

/** Resolves once the tool is off, with a check for the agent whose CLI may still be signed in to it. */
export async function removeBotTool(
  cli: BotToolsHome,
  name: string
): Promise<() => Promise<BotToolSignInLeft | null>> {
  // Before the sign-out, which a refused removal could not undo.
  await assertBotHomePresent(cli.folder)
  const servers = await readBotToolServers(cli.folder)
  const server = servers.find((entry) => entry.name === name)
  const signedOut = await signOut(cli, name, server)
  await changeBotToolServers(cli.folder, (current) =>
    current.filter((server) => server.name !== name)
  )
  return async () => {
    if (signedOut || !hasBotToolsCli(cli) || !server || !('url' in server)) {
      return null
    }
    return cli.agent === 'claude' || (await codexMayBeSignedIn(cli, name, server.url))
      ? cli.agent
      : null
  }
}

/** A deleted bot's sign-ins and Claude sign-in folder; its tool file goes with its home folder. */
export async function forgetBotTools(cli: BotToolsHome): Promise<void> {
  for (const server of await readBotToolServers(cli.folder)) {
    await signOut(cli, server.name, server)
  }
  await rm(cli.signInFolder, { recursive: true, force: true })
}
