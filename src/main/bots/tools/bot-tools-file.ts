// A bot's own tools: a file in its home folder that Orca hands each of the bot's chats at launch (Claude
// as extra MCP config, Codex as thread config), so nothing is written to the owner's own agent config.
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeFileAtomicallyIfUnchanged } from '../../filesystem/atomic-file-publication'
import {
  isSafeBotToolServerIcon,
  type BotOwnTool,
  type BotToolServer,
  type ListedBotOwnTool
} from '#shared/bot-tools'
import { BOT_IS_UNAVAILABLE } from '#shared/bots/move/bot-move'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { redactedBotToolDetail } from './bot-tool-redaction'
import {
  advanceBotToolsEpoch,
  botToolsEpoch,
  botToolSettingsRevision,
  botToolsRevision,
  type BotLaunchedTools
} from './bot-tools-revision'
import { assertBotHomePresent } from '../workspaces/bot-home'
import { botToolsPath } from './bot-tools-path'
import { botToolEntryExtras, type BotToolEntry } from './bot-tool-entry-extras'
import {
  botToolEntries,
  credentialsOf,
  hasInlineHeaders,
  readRawBotToolsSnapshot as readRawSnapshot,
  type BotToolsSnapshot
} from './bot-tools-snapshot'
import {
  botToolCredentialsTransaction,
  changeBotToolCredentials,
  commitBotToolOAuth,
  newBotToolCredentialId,
  botToolCredentialsReader,
  type BotToolCredential,
  type BotToolCredentialsReader
} from './bot-tool-credentials'
import { readBotToolCredentialsReader } from './bot-tool-credentials-async'
import { knownLostBotToolLogins, type BotToolLostLoginFix } from '../tool-oauth/bot-tool-lost-login'

/** A credential saved with a tools change: saved or sourced headers, or a new Orca sign-in. */
export type BotToolNewCredential = BotToolCredential | { url: string; signIn: true }
import { revokeBotToolSignIns } from '../tool-oauth/bot-tool-oauth-revoke'
import { botToolSignInStatusOf } from '../tool-oauth/bot-tool-oauth-tokens'

const stale = () => new BotFailureError('toolsChanged')

export { botToolsPath }
export { botToolEntries, type BotToolsSnapshot } from './bot-tools-snapshot'

/**
 * Writes `entries`, moving any header values into the host's credential store. An entry's `extras`
 * replaces its server's kept extra keys; without them they carry over from its previous entry.
 */
function writeServers(
  folder: string,
  snapshot: BotToolsSnapshot,
  entries: readonly BotToolChange[],
  {
    rename,
    credentials = new Map(),
    file = snapshot.file,
    replaceSignInWithHeaders = false,
    committed
  }: Pick<ChangeOptions, 'rename' | 'credentials' | 'replaceSignInWithHeaders'> & {
    file?: BotToolsSnapshot['file']
    /** Runs once the file is written, before the dropped values are cleaned up. */
    committed?: () => void
  } = {}
): void {
  const added = new Map<string, BotToolCredential>()
  // New sign-ins start signed out, created with the file write and rolled back with it.
  const signIns = new Map<string, string>()
  for (const [id, credential] of credentials) {
    if ('signIn' in credential) {
      signIns.set(id, credential.url)
    } else {
      added.set(id, credential)
    }
  }
  // Names are unique in a read file, so each entry finds its previous one without a search.
  const previousByName = new Map(file.servers.map((entry) => [entry.name, entry]))
  // Nothing changes the store before this write's own changes below, so one read answers every row.
  const saved = botToolCredentialsReader(folder)
  const stored = entries.map(({ server, extras }): Record<string, unknown> => {
    const previous = previousByName.get(rename?.to === server.name ? rename.from : server.name)
    const unknown = botToolEntryExtras(extras ?? previous)
    if (!('url' in server)) {
      return { ...unknown, ...server }
    }
    const { headers, credential, ...rest } = server
    // A row other than the one edited, with the address and credential it had and no values to
    // save, can't newly hold a sign-in for another app; every other row's is checked.
    const checked =
      rename?.to === server.name ||
      previous?.url !== server.url ||
      previous?.credential !== credential ||
      Object.keys(headers ?? {}).length > 0
    const signIn = credential && checked ? saved.oauth(credential) : null
    if (signIn && signIn.url !== server.url) {
      // A new address is another app to sign in to: the old sign-in goes, and a new one starts out.
      const id = newBotToolCredentialId()
      signIns.set(id, server.url)
      return { ...unknown, ...rest, credential: id }
    }
    if (headers && Object.keys(headers).length > 0) {
      // The same id across edits keeps a running chat's relay address working with the new values;
      // host MCP edits can replace an OAuth sign-in with headers while bot edits keep refusing it.
      const previousId = typeof previous?.credential === 'string' ? previous.credential : undefined
      const reusablePreviousId =
        previousId && !(replaceSignInWithHeaders && saved.oauth(previousId))
          ? previousId
          : undefined
      const id = credential ?? reusablePreviousId ?? newBotToolCredentialId()
      added.set(id, { url: server.url, headers })
      return { ...unknown, ...rest, credential: id }
    }
    return { ...unknown, ...rest, ...(credential ? { credential } : {}) }
  })
  const kept = new Set(
    stored.flatMap((server) => (typeof server.credential === 'string' ? [server.credential] : []))
  )
  const removed = new Set([...credentialsOf(snapshot.servers)].filter((id) => !kept.has(id)))
  const text = `${JSON.stringify({ ...file, servers: stored }, null, 2)}\n`
  // A change that changes nothing (a switch already where it's set) writes nothing.
  if (text === snapshot.text && added.size === 0 && signIns.size === 0 && removed.size === 0) {
    return
  }
  const replaced = new Map(
    [...added.keys()].flatMap((id) => {
      const values = saved.credential(id)
      return values ? [[id, values] as const] : []
    })
  )
  // The file still names the old values when its write fails: put them back, drop only new ids
  // and the sign-ins this write created.
  const created: string[] = []
  const rollBack = () => {
    changeBotToolCredentials(
      folder,
      replaced,
      new Set([...added.keys()].filter((id) => !replaced.has(id)))
    )
    for (const id of created) {
      commitBotToolOAuth(folder, id, () => null)
    }
  }
  // Publishes every value or throws having written none, so a refusal has nothing to roll back.
  changeBotToolCredentials(folder, added)
  let written: boolean
  try {
    for (const [id, url] of signIns) {
      const entry = commitBotToolOAuth(folder, id, (current) =>
        current ? undefined : { url, grant: 0, record: { resource: url } }
      )
      if (!entry) {
        throw new BotFailureError('toolCredentialsRaced')
      }
      created.push(id)
    }
    written = writeFileAtomicallyIfUnchanged(
      botToolsPath(folder),
      snapshot.text,
      text,
      // Older files hold header values inline: an earlier copy is never kept beside it.
      { mode: 0o600, credential: true }
    )
  } catch (error) {
    rollBack()
    throw error
  }
  if (!written) {
    rollBack()
    throw stale()
  }
  committed?.()
  revokeBotToolSignIns(changeBotToolCredentials(folder, new Map(), removed))
}

/** The file as it stands; header values an older Orca left inline move to the credential store first. */
async function readMigratedSnapshot(folder: string): Promise<BotToolsSnapshot> {
  const snapshot = await readRawSnapshot(folder)
  if (!snapshot.servers.some(hasInlineHeaders)) {
    return snapshot
  }
  await mkdir(dirname(botToolsPath(folder)), { recursive: true })
  writeServers(folder, snapshot, botToolEntries(snapshot))
  return readRawSnapshot(folder)
}

export function readBotToolsSnapshot(folder: string): Promise<BotToolsSnapshot> {
  return botToolCredentialsTransaction(folder, () => readMigratedSnapshot(folder))
}

export async function readBotToolServers(folder: string): Promise<BotToolServer[]> {
  return (await readBotToolsSnapshot(folder)).servers
}

/**
 * `credentials` are saved with the change, for servers that name them: headers from a source, or a
 * new signed-out sign-in (`{ url, signIn: true }`) for a tool Orca signs in to.
 */
export async function changeBotToolServers(
  folder: string,
  change: (servers: BotToolServer[]) => BotToolServer[],
  expectedVersion?: string,
  rename?: { from: string; to: string },
  credentials?: ReadonlyMap<string, BotToolNewCredential>
): Promise<void> {
  await assertBotHomePresent(folder)
  // Each server's extras carry over from its previous entry inside the write.
  const changeServers = (snapshot: BotToolsSnapshot) =>
    change([...snapshot.servers]).map((server) => ({ server }))
  return changeSnapshot(folder, changeServers, { expectedVersion, rename, credentials })
}

/** A server to write; with `extras`, they replace the ones its entry kept. */
type BotToolChange = { server: BotToolServer; extras?: Record<string, unknown> }

type ChangeOptions = {
  expectedVersion?: string
  rename?: { from: string; to: string }
  credentials?: ReadonlyMap<string, BotToolNewCredential>
  topLevel?: (file: Readonly<Record<string, unknown>>) => Record<string, unknown>
  replaceSignInWithHeaders?: boolean
  /** By who holds them. */
  evenHeld?: boolean
}

let isHeld = (_folder: string): boolean => false
/** Whose tools nobody else changes meanwhile: their entries say what is still to be signed out of. */
export function holdBotTools(held: typeof isHeld): void {
  isHeld = held
}

/** As `changeBotToolServers`; the change can also set each server's extra keys, and `topLevel`
 *  the file's own keys beside `servers`. */
export function changeBotToolEntries(
  folder: string,
  change: (entries: BotToolEntry[]) => BotToolChange[],
  options: ChangeOptions = {}
): Promise<void> {
  return changeSnapshot(folder, (snapshot) => change(botToolEntries(snapshot)), options)
}

function changeSnapshot(
  folder: string,
  change: (snapshot: BotToolsSnapshot) => BotToolChange[],
  {
    expectedVersion,
    rename,
    credentials,
    topLevel,
    replaceSignInWithHeaders,
    evenHeld
  }: ChangeOptions
): Promise<void> {
  return botToolCredentialsTransaction(folder, async () => {
    const snapshot = await readMigratedSnapshot(folder)
    if (!evenHeld && isHeld(folder)) {
      throw new Error(BOT_IS_UNAVAILABLE)
    }
    if (expectedVersion !== undefined && expectedVersion !== snapshot.version) {
      throw stale()
    }
    const entries = change(snapshot)
    const file = topLevel
      ? { ...topLevel(snapshot.file), servers: snapshot.file.servers }
      : undefined
    await mkdir(dirname(botToolsPath(folder)), { recursive: true })
    writeServers(folder, snapshot, entries, {
      rename,
      credentials,
      file,
      replaceSignInWithHeaders,
      committed: () => advanceBotToolsEpoch(folder)
    })
  })
}

/** The revision a launch would read now; concurrent asks for one folder share a read. */
const revisionReads = new Map<string, Promise<string>>()
export function currentBotToolsRevision(folder: string): Promise<string> {
  const running = revisionReads.get(folder)
  if (running) {
    return running
  }
  const epoch = botToolsEpoch(folder)
  const read = readBotToolsSnapshot(folder)
    .then((snapshot) => botToolsRevision(snapshot.version, epoch))
    .finally(() => revisionReads.delete(folder))
  revisionReads.set(folder, read)
  return read
}

export async function writeBotToolServers(
  folder: string,
  servers: readonly BotToolServer[]
): Promise<void> {
  await changeBotToolServers(folder, () => [...servers])
}

/** `folder` is the bot's home, where a tool Orca signs in to has its sign-in. */
export function botOwnTool(server: BotToolServer, folder: string): BotOwnTool {
  return ownTool(server, botToolCredentialsReader(folder), false)
}

/**
 * `botOwnTool` for every server, from one read of the credential store. `unreadable`: a saved entry
 * that doesn't open here reads as a lost sign-in, for a list whose sign-in can replace it.
 */
export function botOwnTools(
  servers: readonly BotToolServer[],
  folder: string,
  { unreadable = false }: { unreadable?: boolean } = {}
): BotOwnTool[] {
  const reader = botToolCredentialsReader(folder)
  return servers.map((server) => ownTool(server, reader, unreadable))
}

/**
 * `botOwnTools` for a tools list: a tool whose saved login is lost says how to replace it, as its
 * server last answered; the list never waits on a server. `unreadable` as in `botOwnTools`, so an
 * entry that doesn't open here reads as lost whatever the server answered (a key server is also
 * `keyMissing`), and Sign out and re-entering its values don't wait on that answer.
 */
export async function listedBotOwnTools(
  servers: readonly BotToolServer[],
  folder: string,
  { unreadable = false }: { unreadable?: boolean } = {}
): Promise<ListedBotOwnTool[]> {
  const reader = await readBotToolCredentialsReader(folder, servers)
  const lost = knownLostBotToolLogins(reader, servers, folder)
  return servers.map((server) => ({
    ...ownTool(server, reader, unreadable, lost),
    revision: botToolSettingsRevision(
      server,
      'url' in server && server.credential ? reader.credential(server.credential) : null
    )
  }))
}

function ownTool(
  server: BotToolServer,
  reader: BotToolCredentialsReader,
  unreadable: boolean,
  lost: ReadonlyMap<string, BotToolLostLoginFix> = new Map()
): BotOwnTool {
  const credential = 'url' in server ? server.credential : undefined
  const oauth = credential ? reader.oauth(credential) : null
  const fix = credential ? lost.get(credential) : undefined
  const signIn = credential
    ? (botToolSignInStatusOf(oauth) ??
      (unreadable && reader.unreadable(credential)
        ? ({ state: 'lost', unreadable: true } as const)
        : fix === 'sign-in'
          ? ({ state: 'lost' } as const)
          : null))
    : null
  const serverIcon =
    signIn?.state === 'signed-in' && isSafeBotToolServerIcon(oauth?.record.serverIcon)
      ? oauth.record.serverIcon
      : undefined
  return {
    name: server.name,
    detail: redactedBotToolDetail(server),
    // A tool with saved values or Orca's own sign-in goes through Orca's relay; its CLI never signs in.
    remote: 'url' in server && !server.credential,
    ...(signIn ? { signIn } : {}),
    ...(fix === 'key' ? { keyMissing: true as const } : {}),
    ...(serverIcon ? { serverIcon } : {})
  }
}

/** A bot's own servers for a launch in its home folder. `launched` comes from the same read, so a
 *  write during launch can't look applied. */
export async function readBotLaunchServers(folder: string): Promise<{
  servers: BotToolServer[]
  launched: BotLaunchedTools
}> {
  // Read before the file: a write in between makes this launch look stale, never current.
  const epoch = botToolsEpoch(folder)
  const snapshot = await readBotToolsSnapshot(folder)
  return {
    servers: snapshot.servers,
    launched: { folder, revision: botToolsRevision(snapshot.version, epoch), epoch }
  }
}
