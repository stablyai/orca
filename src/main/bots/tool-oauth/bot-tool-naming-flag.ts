// The one-time "name it from its server" mark an add leaves on a tool's sealed sign-in record.
import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { BotToolServer } from '../../../shared/bot-tools'
import { botToolCredentialsTransaction, type BotToolOAuthEntry } from '../bot-tool-credentials'
import {
  commitBotToolOAuthAsync,
  readBotToolCredentialsReader
} from '../bot-tool-credentials-async'
import type { BotToolOAuthKey } from './bot-tool-oauth'
import type { BotToolOAuthRecord } from './bot-tool-oauth-record'
import { BotFailureError } from '../../../shared/bots/bot-failure-copy'

type Taken = { entry: BotToolOAuthEntry; generated: string; namedEntry?: string; token: string }

/** A tool's saved entry as the rename compares it: any edit to it gives another. */
export function botToolNamingFingerprint(server: BotToolServer): string {
  const remote = 'url' in server ? server : undefined
  const entry = [server.name, remote?.url, remote?.transport ?? 'http', remote?.credential]
  const headers = Object.keys(remote?.headers ?? {}).sort()
  return createHash('sha256')
    .update(JSON.stringify([...entry, headers]))
    .digest('base64url')
    .slice(0, 22)
}

/** A new sign-in's record, still carrying the add's naming mark from the record it replaces. */
export function keepBotToolNaming(
  previous: BotToolOAuthRecord,
  record: BotToolOAuthRecord
): BotToolOAuthRecord {
  const { nameFromServer, namedEntry } = previous
  return nameFromServer
    ? { ...record, nameFromServer, ...(namedEntry ? { namedEntry } : {}) }
    : record
}

/**
 * In the folder's credentials transaction: commits `change` of the sign-in record when it gives one;
 * null when it gives none, undefined when another write won.
 */
async function commitMark(
  key: BotToolOAuthKey,
  change: (record: BotToolOAuthRecord) => BotToolOAuthRecord | null
): Promise<BotToolOAuthEntry | null | undefined> {
  // Saved headers read as no sign-in, so a header credential is never committed over.
  const seen = (await readBotToolCredentialsReader(key.folder)).oauth(key.credentialId)
  if (!seen || change(seen.record) === null) {
    return null
  }
  const entry = await commitBotToolOAuthAsync(
    key.folder,
    key.credentialId,
    (current) => {
      const record =
        current?.grant === seen.grant && current.url === seen.url ? change(current.record) : null
      return current && record ? { url: current.url, grant: current.grant, record } : undefined
    },
    { statusOnly: true }
  )
  return entry ?? undefined
}

/** Swaps the mark for a rename under way, answering it with the sign-in as committed; null when none, or another write won. */
export function takeBotToolNaming(key: BotToolOAuthKey): Promise<Taken | null> {
  return botToolCredentialsTransaction(key.folder, async () => {
    const token = randomUUID()
    let taken: Omit<Taken, 'entry' | 'token'> | undefined
    const entry = await commitMark(key, (record) => {
      const { nameFromServer, namedEntry, namingToken: _, ...rest } = record
      taken = nameFromServer ? { generated: nameFromServer, namedEntry } : undefined
      return nameFromServer ? { ...rest, namingToken: token } : null
    })
    return entry && taken ? { entry, ...taken, token } : null
  })
}

/** In the rename's tools write: ends the rename `token` began, or false when an edit ended it first. */
export async function finishBotToolNamingInTransaction(
  key: BotToolOAuthKey,
  token: string
): Promise<boolean> {
  const entry = await commitMark(key, ({ namingToken, ...rest }) =>
    namingToken === token ? rest : null
  )
  return Boolean(entry)
}

/** Ends any rename, here or in another Orca, and drops the mark for good, or throws. */
export function dropBotToolNaming(key: BotToolOAuthKey): Promise<void> {
  endBotToolNaming(key)
  return botToolCredentialsTransaction(key.folder, async () => {
    // Another Orca's write to the store can win a commit; the mark is read again each try.
    for (let tries = 0; tries < 3; tries++) {
      const dropped = await commitMark(key, (record) => {
        const { nameFromServer, namedEntry: _, namingToken, ...rest } = record
        return nameFromServer || namingToken ? rest : null
      })
      if (dropped !== undefined) {
        return
      }
    }
    throw new BotFailureError('toolNotUpdated')
  })
}

// Renames under way after a sign-in took the mark; an edit ends its tool's.
const pending = new Map<string, symbol>()
const pendingKey = (key: BotToolOAuthKey): string => `${resolve(key.folder)}\0${key.credentialId}`

export function beginBotToolNaming(key: BotToolOAuthKey): symbol {
  const token = Symbol('naming')
  pending.set(pendingKey(key), token)
  return token
}

export function isBotToolNamingPending(key: BotToolOAuthKey, token: symbol): boolean {
  return pending.get(pendingKey(key)) === token
}

/** Ends the rename `token` began, or with no token whichever is under way. */
export function endBotToolNaming(key: BotToolOAuthKey, token?: symbol): void {
  if (!token || isBotToolNamingPending(key, token)) {
    pending.delete(pendingKey(key))
  }
}

// A legacy Connect polls by the name it started under; a rename after its sign-in keeps that name
// pointing at its credential for a while.
const RENAMED_AWAY_MS = 5 * 60_000
const renamedAway = new Map<string, { credentialId: string; until: number }>()

export function noteBotToolRenamedAway(key: BotToolOAuthKey, from: string): void {
  renamedAway.set(`${resolve(key.folder)}\0${from}`, {
    credentialId: key.credentialId,
    until: Date.now() + RENAMED_AWAY_MS
  })
}

/** The credential a recent automatic rename took away from `name`; null once that's long past. */
export function botToolRenamedAwayFrom(folder: string, name: string): string | null {
  const id = `${resolve(folder)}\0${name}`
  const renamed = renamedAway.get(id)
  if (renamed && renamed.until > Date.now()) {
    return renamed.credentialId
  }
  renamedAway.delete(id)
  return null
}
