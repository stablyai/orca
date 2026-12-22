// A bot's tool credentials: each HTTP tool's real address with its saved headers, a source Orca fills
// per call, or Orca's own sign-in to the app. Each entry is sealed whole on the host, bound to its bot
// folder and id, so the bot's agent only ever gets Orca's relay address and its own token.
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { announceBotToolCredentialsEnded } from './bot-tool-credential-ended'
import {
  type BotToolCredential,
  type Entry,
  fingerprintsOf,
  parseStoredFile,
  refuseUnsealedSecrets,
  replaceHeaderEntries,
  sealEntry,
  serializeStoredFile,
  type Stored
} from './bot-tool-credential-envelope'
import { announceIfShownChanged } from './bot-tool-sign-in-changed'
import {
  BotToolOAuthRecordSchema,
  type BotToolOAuthRecord
} from './tool-oauth/bot-tool-oauth-record'

export type { BotToolCredential, BotToolOAuthRecord }

/**
 * Orca's own sign-in to an app. `grant` names the sign-in: it changes when the account is replaced or
 * signed out, never when a token is refreshed. `revision` changes on every commit, tokens included.
 */
export type BotToolOAuthEntry = {
  url: string
  grant: number
  revision: number
  record: BotToolOAuthRecord
}

let rootOverride: string | null = null

/** Tests point the store at a temporary folder. */
export function useBotToolCredentialsRoot(root: string | null): void {
  rootOverride = root
}

const credentialsRoot = (): string =>
  rootOverride ?? join(homedir(), '.orca', 'bot-tool-credentials')

export const botToolCredentialsPath = (folder: string): string =>
  join(
    credentialsRoot(),
    `${createHash('sha256').update(resolve(folder)).digest('hex').slice(0, 32)}.json`
  )

export const newBotToolCredentialId = (): string => randomBytes(12).toString('base64url')

function readCredentialFile(folder: string) {
  const path = botToolCredentialsPath(folder)
  const read = () => {
    try {
      return readFileSync(path, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  }
  const text = read()
  const file = parseStoredFile(folder, text)
  // Publish only if another Orca hasn't changed this file since we read it.
  const publish = () => {
    const serialized = serializeStoredFile(file)
    if (serialized === null) {
      if (read() !== text) {
        return false
      }
      rmSync(path, { force: true })
      return true
    }
    let published = false
    writeSecureFile(path, serialized, {
      durable: true,
      shouldPublish: () => (published = read() === text)
    })
    return published
  }
  return Object.assign(file, { publish })
}

const entryOf = (stored: Stored, id: string): Entry | null =>
  Object.hasOwn(stored, id) ? stored[id]!.entry : null

// One queue per folder for every write: the tools file and its credentials, sign-ins, refreshes and
// removals. A writer that waits on the network does so outside it and checks a revision inside it.
const queues = new Map<string, Promise<unknown>>()

/** Runs `work` after every earlier transaction on this folder's credentials has settled. */
export function botToolCredentialsTransaction<T>(folder: string, work: () => Promise<T> | T) {
  const key = resolve(folder)
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(work)
  queues.set(key, next)
  void next
    .catch(() => undefined)
    .finally(() => {
      if (queues.get(key) === next) {
        queues.delete(key)
      }
    })
  return next
}

/** One header or source credential, opened and checked against its folder and id; null for none or a sign-in. */
export function readBotToolCredential(folder: string, id: string): BotToolCredential | null {
  return botToolCredentialsReader(folder).credential(id)
}

/** The sign-in a credential id holds, or null when it holds none or something else. */
export function readBotToolOAuth(folder: string, id: string): BotToolOAuthEntry | null {
  return botToolCredentialsReader(folder).oauth(id)
}

export type BotToolCredentialsReader = {
  credential: (id: string) => BotToolCredential | null
  oauth: (id: string) => BotToolOAuthEntry | null
  /** An entry is stored under `id` but doesn't open here (sealed under another keychain, or moved). */
  unreadable: (id: string) => boolean
  /** Anything is stored under `id`, opened or not. */
  has: (id: string) => boolean
}

/**
 * `readBotToolCredential` and `readBotToolOAuth` for many ids from one read of the store, taken on
 * the first id asked for, so a caller with none reads nothing. Only the entries asked for are opened.
 */
export function botToolCredentialsReader(folder: string): BotToolCredentialsReader {
  let sealed: Stored | undefined
  const store = () => (sealed ??= readCredentialFile(folder).stored)
  const entry = (id: string) => entryOf(store(), id)
  return {
    credential: (id) => credentialOf(entry(id)),
    oauth: (id) => oauthOf(entry(id)),
    unreadable: (id) => Object.hasOwn(store(), id) && entry(id) === null,
    has: (id) => Object.hasOwn(store(), id)
  }
}

function credentialOf(entry: Entry | null): BotToolCredential | null {
  if (!entry || entry.kind === 'oauth') {
    return null
  }
  return {
    url: entry.url,
    ...(entry.kind === 'source' ? { source: entry.source } : {}),
    headers: { ...entry.headers }
  }
}

function oauthOf(entry: Entry | null): BotToolOAuthEntry | null {
  if (entry?.kind !== 'oauth') {
    return null
  }
  const record = BotToolOAuthRecordSchema.safeParse(entry.record)
  return {
    url: entry.url,
    grant: entry.grant,
    revision: entry.revision,
    record: record.success ? record.data : { resource: entry.url }
  }
}

/**
 * Changes for an editor's stale check and the tools revision: saved values for headers, but only the
 * address and sign-in for an app Orca signs in to, so a refreshed token restarts no chat.
 */
export function botToolCredentialsFingerprint(folder: string, ids: ReadonlySet<string>): string {
  return JSON.stringify([...botToolCredentialFingerprints(folder, ids)()])
}

/**
 * `botToolCredentialsFingerprint`'s part for each credential, by id, from one read of the store taken
 * now; its entries are opened only the first time the answer is asked for, so a reader that never
 * needs it opens none.
 */
export function botToolCredentialFingerprints(
  folder: string,
  ids: ReadonlySet<string>
): () => Map<string, unknown> {
  if (ids.size === 0) {
    return () => new Map()
  }
  return fingerprintsOf(readCredentialFile(folder).stored, ids)
}

export function botToolCredentialMetadata(folder: string, id: string | undefined) {
  const entry = id ? entryOf(readCredentialFile(folder).stored, id) : null
  return {
    headerNames: entry && entry.kind !== 'oauth' ? Object.keys(entry.headers) : [],
    credentialKind: entry?.kind ?? null,
    credentialRevision:
      entry?.kind === 'oauth' ? `oauth:${entry.revision}` : (entry?.revision ?? null)
  }
}

/** Header names only, for an editor that shows which values are saved. */
export function botToolCredentialHeaderNames(folder: string, id: string): string[] {
  return botToolCredentialMetadata(folder, id).headerNames
}

const signInManaged = () => new BotFailureError('toolSignInManaged')

/** Restore the original seals on a failed tools write, including entries predating revisions. */
export function stageBotToolCredentials(
  folder: string,
  added: ReadonlyMap<string, BotToolCredential>
) {
  const { restore } = writeBotToolCredentials(folder, added, new Set())
  return () => {
    if (!restore) {
      return
    }
    const rollback = readCredentialFile(folder)
    const ended = restore(rollback)
    if (!rollback.publish()) {
      throw new BotFailureError('toolCredentialsRaced')
    }
    announceBotToolCredentialsEnded(folder, ended)
  }
}

/**
 * Adds `added` and drops `removed`, inside the folder's transaction; answers the sign-ins it dropped,
 * for the caller to revoke. Saved headers never replace a sign-in.
 */
export function changeBotToolCredentials(
  folder: string,
  added: ReadonlyMap<string, BotToolCredential>,
  removed: ReadonlySet<string> = new Set()
): BotToolOAuthEntry[] {
  return writeBotToolCredentials(folder, added, removed).dropped
}

function writeBotToolCredentials(
  folder: string,
  added: ReadonlyMap<string, BotToolCredential>,
  removed: ReadonlySet<string>
) {
  const dropped: BotToolOAuthEntry[] = []
  if (added.size === 0 && removed.size === 0) {
    return { dropped }
  }
  refuseUnsealedSecrets(
    [...added.values()].some((credential) => Object.keys(credential.headers).length > 0)
  )
  const edit = readCredentialFile(folder)
  const current = edit.stored
  for (const id of added.keys()) {
    if (entryOf(current, id)?.kind === 'oauth') {
      throw signInManaged()
    }
  }
  const ended: string[] = []
  for (const id of removed) {
    const opened = entryOf(current, id)
    // Never delete an entry that doesn't open here: keep unreadable envelopes untouched on disk.
    if (!opened) {
      continue
    }
    const oauth = oauthOf(opened)
    if (oauth) {
      dropped.push(oauth)
    }
    ended.push(id)
    delete current[id]
  }
  if (added.size === 0 && ended.length === 0) {
    return { dropped }
  }
  const restore = replaceHeaderEntries(folder, edit, added)
  if (!edit.publish()) {
    throw new BotFailureError('toolCredentialsRaced')
  }
  announceBotToolCredentialsEnded(folder, ended)
  return { dropped, restore }
}

/**
 * Commits a sign-in in one step: `change` gets the stored entry (null when there is none) and answers
 * the next one, null to remove it, or `undefined` to leave it as it is. Each commit bumps the revision,
 * except a `statusOnly` one (no tokens change), so a refresh under way still commits its tokens.
 * `replaceUnreadable`: commit only over an entry that doesn't open here, which `change` sees as null.
 * Answers the entry as committed, or `undefined` when nothing was written.
 */
export function commitBotToolOAuth(
  folder: string,
  id: string,
  change: (
    current: BotToolOAuthEntry | null
  ) => { url: string; grant: number; record: BotToolOAuthRecord } | null | undefined,
  {
    statusOnly = false,
    replaceUnreadable = false
  }: { statusOnly?: boolean; replaceUnreadable?: boolean } = {}
): BotToolOAuthEntry | null | undefined {
  const edit = readCredentialFile(folder)
  const stored = edit.stored
  const existing = entryOf(stored, id)
  if (Object.hasOwn(edit.unparsedEnvelopes, id)) {
    return undefined
  }
  const unreadable = existing === null && Object.hasOwn(stored, id)
  // Only an entry stored under `id` that doesn't open here (a reset keychain) is replaced.
  if (replaceUnreadable ? !unreadable : unreadable) {
    return undefined
  }
  if (existing && existing.kind !== 'oauth') {
    throw signInManaged()
  }
  const current = oauthOf(existing)
  const next = change(current)
  if (next === undefined) {
    return undefined
  }
  const revision = (current?.revision ?? 0) + (statusOnly && current ? 0 : 1)
  if (next === null) {
    if (!Object.hasOwn(stored, id)) {
      return undefined
    }
    delete stored[id]
  } else {
    const record = BotToolOAuthRecordSchema.parse(next.record)
    refuseUnsealedSecrets(Boolean(record.tokens || record.client?.client_secret))
    stored[id] = sealEntry(folder, id, {
      kind: 'oauth',
      url: next.url,
      grant: next.grant,
      revision,
      record
    })
  }
  if (!edit.publish()) {
    return undefined
  }
  if (current && (next === null || next.grant !== current.grant || next.url !== current.url)) {
    announceBotToolCredentialsEnded(folder, [id])
  }
  announceIfShownChanged(folder, current, next)
  return next === null ? null : { ...next, revision }
}

/** A deleted bot's credentials; answers its sign-ins for the caller to revoke. */
export function forgetBotToolCredentials(folder: string): BotToolOAuthEntry[] {
  let ids: string[] = []
  let entries: BotToolOAuthEntry[] = []
  try {
    const stored = readCredentialFile(folder).stored
    ids = Object.keys(stored)
    entries = Object.values(stored).flatMap((slot) => {
      const read = oauthOf(slot.entry)
      return read ? [read] : []
    })
  } catch {
    // An unreadable file still goes; there's nothing in it to revoke.
  }
  rmSync(botToolCredentialsPath(folder), { force: true })
  announceBotToolCredentialsEnded(folder, ids)
  return entries
}
