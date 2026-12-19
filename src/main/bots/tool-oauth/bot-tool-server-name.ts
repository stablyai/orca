// A gateway gives every server it fronts one host, so a URL tool takes the server's own name instead.
import { freeBotToolName, type BotToolServer } from '../../../shared/bot-tools'
import { botToolNameFromServerInfo, isAutoBotToolName } from '../../../shared/bot-tool-server-name'
import { resolve } from 'node:path'
import { onBotToolCredentialEnded } from '../bot-tool-credential-ended'
import { readBotToolCredentialsReader } from '../bot-tool-credentials-async'
import { announceBotToolSignInChanged } from '../bot-tool-sign-in-changed'
import { changeBotToolEntries } from '../bot-tools-file'
import { botToolEntriesOf } from '../bot-tools-path'
import type { BotToolsHome } from '../bot-tools-host'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import { discoveryOptions, expiring, type BotToolOAuthKey } from './bot-tool-oauth'
import {
  beginBotToolNaming,
  botToolNamingFingerprint,
  endBotToolNaming,
  finishBotToolNamingInTransaction,
  isBotToolNamingPending,
  noteBotToolRenamedAway,
  takeBotToolNaming
} from './bot-tool-naming-flag'
import { signedInServerInfo } from './bot-tool-oauth-discovery'
import type { BotToolServerInfo } from './mcp-initialize-answer'

const NAMING_DEADLINE_MS = 15_000

class Skip extends Error {}

/** Names a new tool can't take, incl. every host-list server (the bot may opt in later); throws on a failed read. */
async function takenNames(cli: BotToolsHome, except?: string): Promise<Set<string>> {
  // Lazy: the host reaches Claude's stream client, which boot paths must not load.
  const { inheritedTools } = await import('../bot-tools-host')
  const [servers, inherited, host] = await Promise.all([
    botToolEntriesOf(cli.folder),
    inheritedTools(cli),
    botToolEntriesOf(mcpHostListFolder())
  ])
  return new Set([
    ...servers.map((server) => server.name).filter((name) => name !== except),
    ...inherited.filter((tool) => !tool.plugin).map((tool) => tool.name),
    ...host.map((server) => server.name)
  ])
}

async function serverName(
  cli: BotToolsHome,
  server: { name: string; url: string },
  info: BotToolServerInfo | null,
  except?: string
): Promise<string | null> {
  const wanted = botToolNameFromServerInfo(info ?? undefined, server.url)
  if (!wanted) {
    return null
  }
  const name = freeBotToolName(wanted, await takenNames(cli, except))
  return name === server.name ? null : name
}

/** `server` under the name its anonymous `initialize` gave; as given on any failure. */
export async function withServerName(
  cli: BotToolsHome,
  server: BotToolServer,
  info: BotToolServerInfo | undefined
): Promise<BotToolServer> {
  if (!info || !('url' in server) || !isAutoBotToolName(server.name, server.url)) {
    return server
  }
  try {
    const name = await serverName(cli, server, info)
    return name ? { ...server, name } : server
  } catch {
    return server
  }
}

/** After a tool's first sign-in, renames it from the server if it still has the name Orca made up; never throws. */
export async function nameSignedInBotTool(
  home: () => Promise<BotToolsHome>,
  key: BotToolOAuthKey
): Promise<void> {
  // The token in hand dies with its grant: any end of this credential cuts the request.
  const ended = new AbortController()
  const folder = resolve(key.folder)
  const stopListening = onBotToolCredentialEnded((end) => {
    if (end.folder === folder && end.credentialId === key.credentialId) {
      ended.abort()
    }
  })
  const signal = AbortSignal.any([ended.signal, AbortSignal.timeout(NAMING_DEADLINE_MS)])
  let token: symbol | undefined
  try {
    // One shot: the first sign-in takes the mark, whatever the server answers.
    const naming = await takeBotToolNaming(key)
    token = naming ? beginBotToolNaming(key) : undefined
    const entry = naming?.entry
    const tokens = entry?.record.tokens
    // A refresh just for a name could end a fresh sign-in, so only an unexpired token is used.
    if (!naming || !entry || !tokens || expiring(entry.record, 0)) {
      return
    }
    const from = naming.generated
    const listed = (await botToolEntriesOf(key.folder)).find(
      (other) => other.credential === key.credentialId
    )
    if (listed?.name !== from || listed.url !== entry.url) {
      return
    }
    const server = { name: from, url: entry.url }
    // Another Orca's sign-out isn't announced here: the token goes out only under its own grant.
    const live = (await readBotToolCredentialsReader(key.folder)).oauth(key.credentialId)
    if (signal.aborted || live?.grant !== entry.grant || live.url !== entry.url) {
      return
    }
    const info = await signedInServerInfo(
      server.url,
      tokens.access_token,
      entry.record.resource,
      discoveryOptions(signal)
    )
    const to = await serverName(await home(), server, info, from)
    const current = (await readBotToolCredentialsReader(key.folder)).oauth(key.credentialId)
    if (!to || current?.grant !== entry.grant || current.url !== server.url) {
      return
    }
    await changeBotToolEntries(
      key.folder,
      (entries) => {
        const servers = entries.map((entry) => entry.server)
        const tool = servers.find((other) => other.name === from)
        if (
          signal.aborted ||
          !tool ||
          // Any edit since the add (address, headers, sign-in) leaves the tool as the user saved it.
          botToolNamingFingerprint(tool) !== naming.namedEntry ||
          servers.some((other) => other.name === to) ||
          // An edit meanwhile ends the rename, even one that came back to the same name.
          !token ||
          !isBotToolNamingPending(key, token)
        ) {
          throw new Skip()
        }
        return entries.map((entry) =>
          entry.server === tool ? { server: { ...tool, name: to } } : entry
        )
      },
      {
        rename: { from, to },
        // The rename this sign-in began, still under way in the store: an edit in any Orca ends it.
        beforeWrite: async () => {
          if (!(await finishBotToolNamingInTransaction(key, naming.token))) {
            throw new Skip()
          }
        }
      }
    )
    noteBotToolRenamedAway(key, from)
    // Clients learn of tools-file changes only through this, so none keeps the old name.
    announceBotToolSignInChanged(key.folder)
  } catch {
    // Best effort: the tool keeps the name it was added under.
  } finally {
    stopListening()
    endBotToolNaming(key, token)
  }
}
