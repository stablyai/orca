// Which of a bot's tools Orca signs in to: a new address is sorted by what it answers, and a tool
// that has Orca's sign-in is found by name for Connect and its status.
import { hostname } from 'node:os'
import type { BotOwnTool, BotToolServer } from '../../../shared/bot-tools'
import { isAutoBotToolName } from '../../../shared/bot-tool-server-name'
import {
  botToolSignInFailureWords,
  type BotToolSignInFailure,
  type BotToolSignInProgress
} from '../../../shared/bot-tool-sign-in'
import { newBotToolCredentialId } from '../bot-tool-credentials'
import { readBotToolCredentialsReader } from '../bot-tool-credentials-async'
import { botOwnTool, readBotToolServers, type BotToolNewCredential } from '../bot-tools-file'
import type { BotToolsHome } from '../bot-tools-host'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import { discoverBotToolAuth } from './bot-tool-oauth-discovery'
import type { BotToolServerInfo } from './mcp-initialize-answer'
import { adoptLostBotToolSignIn, lostBotToolLogin } from './bot-tool-lost-login'
import { BotToolSignInError, discoveryOptions, type BotToolOAuthKey } from './bot-tool-oauth'
import { botToolSignInProgress, connectBotToolSignIn } from './bot-tool-sign-in-flows'
import { nameSignedInBotTool, withServerName } from './bot-tool-server-name'
import { botToolNamingFingerprint, botToolRenamedAwayFrom } from './bot-tool-naming-flag'
import { BotFailureError } from '../../../shared/bots/bot-failure-copy'
import { botToolEntriesOf, isRequestedBotTool } from '../bot-tools-path'

/**
 * A new tool as it should be added: an address that needs a sign-in gets a credential id Orca signs
 * in under (`signIn`, the credential to add with it). One with saved values, or that answers without a sign-in, is added as given.
 * Throws, in the host's words, when the address can't be used.
 */
export async function classifyAddedBotTool(
  server: BotToolServer,
  signal?: AbortSignal,
  onServerInfo?: (info: BotToolServerInfo) => void
): Promise<{ server: BotToolServer; signIn?: ReadonlyMap<string, BotToolNewCredential> }> {
  const sorted = await sortAddedBotTool(server, signal, onServerInfo)
  if ('failure' in sorted) {
    throw new Error(botToolSignInMessage(sorted.failure))
  }
  return sorted
}

/** As `classifyAddedBotTool`, answering why an address can't be used instead of throwing. */
export async function sortAddedBotTool(
  server: BotToolServer,
  signal?: AbortSignal,
  onServerInfo?: (info: BotToolServerInfo) => void
): Promise<
  | { server: BotToolServer; signIn?: ReadonlyMap<string, BotToolNewCredential> }
  | { failure: 'unsupported' | 'unavailable' }
> {
  if (!('url' in server) || server.credential || Object.keys(server.headers ?? {}).length > 0) {
    return { server }
  }
  const need = await discoverBotToolAuth(server.url, {
    ...discoveryOptions(signal),
    ...(onServerInfo ? { onServerInfo } : {})
  })
  if (need.kind === 'none') {
    return { server }
  }
  if (need.kind === 'oauth') {
    const id = newBotToolCredentialId()
    // The tools file and the signed-out sign-in are written in one transaction.
    return {
      server: { ...server, credential: id },
      signIn: new Map([[id, { url: server.url, signIn: true }]])
    }
  }
  return { failure: need.kind }
}

/** Adds `given`, with Orca's sign-in when it needs one; `nameFromServer`: its name was generated, not chosen. */
export async function addSortedBotTool(
  cli: BotToolsHome,
  given: BotToolServer,
  signal?: AbortSignal,
  { nameFromServer: generated = false }: { nameFromServer?: boolean } = {}
): Promise<BotOwnTool> {
  // A pasted name the user then pointed at another address is no longer the made-up one.
  const nameFromServer = generated && 'url' in given && isAutoBotToolName(given.name, given.url)
  let info: BotToolServerInfo | undefined
  const sorted = await classifyAddedBotTool(
    given,
    signal,
    nameFromServer ? (answered) => (info = answered) : undefined
  )
  // A server that wants a sign-in is named by its signed-in answer, not a gateway's anonymous one.
  const signIn =
    nameFromServer && sorted.signIn
      ? new Map(
          [...sorted.signIn].map(([id, credential]) => [
            id,
            'signIn' in credential
              ? {
                  ...credential,
                  nameFromServer: sorted.server.name,
                  namedEntry: botToolNamingFingerprint(sorted.server)
                }
              : credential
          ])
        )
      : sorted.signIn
  // The host reaches Claude's stream client; boot MCP list paths only classify.
  const { addBotTool } = await import('../bot-tools-host')
  let server = signIn ? sorted.server : await withServerName(cli, sorted.server, info)
  try {
    await addBotTool(cli, server, signIn)
  } catch (error) {
    // Another add took the server's name meanwhile.
    if (server === sorted.server || !isNameTaken(error)) {
      throw error
    }
    server = sorted.server
    await addBotTool(cli, server, signIn)
  }
  return botOwnTool(server, cli.folder)
}

const isNameTaken = (error: unknown): boolean =>
  error instanceof BotFailureError &&
  (error.data.botFailure.code === 'toolNameTaken' ||
    error.data.botFailure.code === 'toolNameTakenByAgent')

/**
 * The tool's sign-in, when Orca signs in to it; null for any other tool. `starting`: a new sign-in
 * starts on it, so a lost saved login (see bot-tool-lost-login) becomes a signed-out sign-in when
 * its server offers one. Throws `BotToolSignInError` when it doesn't.
 */
export async function ownedSignInKey(
  folder: string,
  name: string,
  starting?: { signal?: AbortSignal },
  id?: string
): Promise<BotToolOAuthKey | null> {
  const server = (await readBotToolServers(folder)).find((entry) =>
    isRequestedBotTool(
      { name: entry.name, credential: 'url' in entry ? entry.credential : undefined },
      name,
      id
    )
  )
  // By id, the tool the client opened, never another that took its old name.
  if (id && !server) {
    throw new BotFailureError('toolGone')
  }
  if (!server || !('url' in server) || !server.credential) {
    return null
  }
  const key = { folder, credentialId: server.credential }
  const reader = await readBotToolCredentialsReader(folder)
  if (reader.oauth(server.credential)) {
    return key
  }
  const lost = starting ? lostBotToolLogin(reader, server) : null
  if (!lost) {
    return null
  }
  const adopted = await adoptLostBotToolSignIn(
    folder,
    server.credential,
    server.url,
    lost,
    starting?.signal
  )
  return adopted ? key : null
}

/** The host's words for a failure, for the CLI and any client that shows the host's message. */
export function botToolSignInMessage(code: BotToolSignInFailure): string {
  return botToolSignInFailureWords(code, hostname())
}

/** What an Orca from before `bots.tools.signIn.*` is told for a tool Orca signs in to: no CLI sign-in instead. */
export const BOT_TOOL_SIGN_IN_NEEDS_UPDATE = 'Update Orca on this device to sign in to this app.'

/**
 * Connect for a tool Orca signs in to; null for any other tool. The browser opens on this computer,
 * so only a caller here (its desktop window or CLI) can use it; another device signs in through
 * `bots.tools.signIn.*`, so one calling this is an older Orca.
 */
export async function connectOwnedBotTool(
  folder: string,
  name: string,
  {
    caller,
    signal,
    home
  }: {
    caller?: RpcCallerIdentity
    signal?: AbortSignal
    /** The bot's tools home, for naming the tool from its server once signed in. */
    home?: () => Promise<BotToolsHome>
  }
): Promise<{ attemptId: string; authorizationOrigin: string } | null> {
  try {
    const key = await ownedSignInKey(folder, name, { signal })
    if (!key) {
      return null
    }
    if (caller?.kind !== 'local-cli' && caller?.kind !== 'desktop') {
      throw new Error(BOT_TOOL_SIGN_IN_NEEDS_UPDATE)
    }
    return await connectBotToolSignIn(
      key,
      home ? (signedIn) => void nameSignedInBotTool(home, signedIn) : undefined
    )
  } catch (error) {
    throw error instanceof BotToolSignInError ? new Error(botToolSignInMessage(error.code)) : error
  }
}

// The legacy watch's words for a Connect Orca runs itself, so either kind of tool reads the same.
const LEGACY_STATUS = { idle: 'none', waiting: 'pending', done: 'done', failed: 'failed' } as const

/** How a tool Orca signs in to stands, in the legacy words and in full; null for any other tool. */
/** The sign-in a recent automatic rename took from `name`, while no tool has that name. */
async function renamedAwayKey(folder: string, name: string): Promise<BotToolOAuthKey | null> {
  const credentialId = botToolRenamedAwayFrom(folder, name)
  if (!credentialId || (await botToolEntriesOf(folder)).some((tool) => tool.name === name)) {
    return null
  }
  return { folder, credentialId }
}

export async function ownedBotToolSignInStatus(
  folder: string,
  name: string
): Promise<{ status: string; progress: BotToolSignInProgress } | null> {
  const key = (await ownedSignInKey(folder, name)) ?? (await renamedAwayKey(folder, name))
  if (!key) {
    return null
  }
  const progress = botToolSignInProgress(key)
  return { status: LEGACY_STATUS[progress.state], progress }
}
