import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import {
  BotToolInputSchema,
  botToolInputError,
  type BotToolDetails,
  type BotToolInput,
  type BotToolSecretInput,
  type BotToolServer
} from '../../shared/bot-tools'
import { readBotToolsSnapshot } from './bot-tools-file'
import {
  botToolCredentialHeaderNames,
  type botToolCredentialMetadata,
  readBotToolCredential,
  readBotToolOAuth
} from './bot-tool-credentials'

export async function readBotToolDetails(folder: string, name: string): Promise<BotToolDetails> {
  const { servers, version, credentialMetadata } = await readBotToolsSnapshot(folder)
  const server = servers.find((entry) => entry.name === name)
  if (!server) {
    throw new BotFailureError('toolGone')
  }
  const metadata = 'url' in server ? credentialMetadata(server.credential) : undefined
  return botToolDetailsOf(folder, server, version, metadata)
}

/** Only bot tools report credential metadata. Host MCP servers show just the masked names. */
export function botToolDetailsOf(
  folder: string,
  server: BotToolServer,
  version: string,
  metadata?: ReturnType<typeof botToolCredentialMetadata>
): BotToolDetails {
  const masked = (names: string[]) => names.map((key) => ({ key, configured: true }))
  if ('command' in server) {
    const { name, command, args, env } = server
    return { version, server: { name, command, args, env: masked(Object.keys(env ?? {})) } }
  }
  const names =
    metadata?.headerNames ??
    (server.credential
      ? botToolCredentialHeaderNames(folder, server.credential)
      : Object.keys(server.headers ?? {}))
  return {
    version,
    server: {
      name: server.name,
      url: server.url,
      transport: 'http',
      headers: masked(names),
      ...(metadata && {
        credentialKind: metadata.credentialKind,
        credentialRevision: metadata.credentialRevision
      })
    }
  }
}

export function resolveBotToolInput(
  input: BotToolInput,
  previous?: BotToolServer,
  platform: NodeJS.Platform = process.platform
): BotToolServer {
  const result = BotToolInputSchema.safeParse(input)
  if (!result.success) {
    throw new BotFailureError('toolDetailsInvalid')
  }
  const draft = result.data
  const remote = 'url' in draft
  const destinationUnchanged =
    previous &&
    (remote
      ? 'url' in previous && new URL(previous.url).origin === new URL(draft.url).origin
      : 'command' in previous && previous.command === draft.command)
  const saved =
    previous &&
    (remote
      ? 'url' in previous
        ? previous.headers
        : undefined
      : 'command' in previous
        ? previous.env
        : undefined)
  const rows = remote ? draft.headers : draft.env
  const validationError = botToolInputError(draft, platform)
  if (validationError) {
    throw new Error(validationError)
  }
  const entries = rows.map((row: BotToolSecretInput): [string, string] => {
    let value = row.value
    if (row.keep) {
      if (!destinationUnchanged) {
        throw new BotFailureError('toolDestinationChanged')
      }
      value = savedValue(saved, row.key, remote)
      if (value === undefined) {
        throw new BotFailureError('toolSavedValueGone')
      }
    }
    if (value === undefined || (!row.keep && value === '') || (remote && /[\r\n]/.test(value))) {
      throw new BotFailureError('toolValueMissing')
    }
    return [row.key, value]
  })
  const secrets = Object.fromEntries(entries)
  // The editor never sees a sign-in: with no headers it stays, and a new address starts a new one.
  const signIn =
    previous && 'url' in previous && entries.length === 0 ? previous.credential : undefined
  return remote
    ? {
        name: draft.name,
        url: draft.url,
        transport: 'http',
        headers: secrets,
        ...(signIn ? { credential: signIn } : {})
      }
    : { name: draft.name, command: draft.command, args: draft.args, env: secrets }
}

/** A kept row's saved value: header names ignore case and exact spelling wins; environment names are exact. */
function savedValue(
  saved: Record<string, string> | undefined,
  key: string,
  header: boolean
): string | undefined {
  if (!saved) {
    return undefined
  }
  // Why hasOwn: a name like `constructor` would otherwise read Object.prototype.
  if (Object.hasOwn(saved, key)) {
    return saved[key]
  }
  if (!header) {
    return undefined
  }
  const match = Object.keys(saved).find((name) => name.toLowerCase() === key.toLowerCase())
  return match === undefined ? undefined : saved[match]
}

/**
 * A stored tool as an edit starts from: its saved values and the address they're bound to, and a
 * credential id only for Orca's own sign-in, which the edit keeps.
 */
export function withSavedBotToolHeaders(folder: string, server: BotToolServer): BotToolServer {
  if (!('url' in server) || !server.credential) {
    return server
  }
  if (readBotToolOAuth(folder, server.credential)) {
    // Its tokens are Orca's own sign-in; a generic edit keeps the id and changes no values.
    return server
  }
  const { credential, ...rest } = server
  const saved = readBotToolCredential(folder, credential)
  if (saved?.source) {
    // Its headers come from a source Orca fills per call; a generic edit would drop them.
    throw new BotFailureError('toolSourceManaged')
  }
  return saved ? { ...rest, url: saved.url, headers: saved.headers } : rest
}
