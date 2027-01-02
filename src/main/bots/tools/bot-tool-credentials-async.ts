// Async reads and writes of a bot's sealed tool credentials, off the main event loop.
import { readFile, rm } from 'node:fs/promises'
import type { BotToolServer } from '#shared/bot-tools'
import { inCredentialFileOrder, stageCredentialFile } from '../../credentials/credential-file-io'
import { announceBotToolCredentialsEnded } from './bot-tool-credential-ended'
import {
  type Entry,
  parseStoredFile,
  refuseUnsealedSecrets,
  sealEntry,
  serializeStoredFile,
  type Stored,
  type StoredFile
} from './bot-tool-credential-envelope'
import {
  botToolCredentialsPath,
  botToolCredentialsTransaction,
  envelopeOf,
  type BotToolCredential,
  type BotToolCredentialsReader,
  type BotToolOAuthEntry
} from './bot-tool-credentials'
import { announceBotToolSignInChanged } from './bot-tool-sign-in-changed'
import { BotToolOAuthRecordSchema } from '../tool-oauth/bot-tool-oauth-record'

async function readFileTextAsync(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

const entryOf = (stored: Stored, id: string): Entry | null =>
  Object.hasOwn(stored, id) ? stored[id]!.entry : null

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

function readerFor(file: StoredFile): BotToolCredentialsReader {
  const { stored } = file
  const entry = (id: string) => entryOf(stored, id)
  return {
    credential: (id) => credentialOf(entry(id)),
    oauth: (id) => oauthOf(entry(id)),
    unreadable: (id) => Object.hasOwn(stored, id) && entry(id) === null,
    has: (id) => Object.hasOwn(stored, id),
    envelope: (id) => envelopeOf(file, id)
  }
}

const EMPTY_READER: BotToolCredentialsReader = readerFor({
  stored: {},
  unparsedEnvelopes: {},
  olderLayout: null
})

/**
 * Async `botToolCredentialsReader`: reads the store off the event loop; entries still open lazily.
 * When `servers` is passed and none names a credential, reads nothing.
 */
export async function readBotToolCredentialsReader(
  folder: string,
  servers?: readonly BotToolServer[]
): Promise<BotToolCredentialsReader> {
  if (servers && !servers.some((server) => 'url' in server && server.credential)) {
    return EMPTY_READER
  }
  const text = await readFileTextAsync(botToolCredentialsPath(folder))
  return readerFor(parseStoredFile(folder, text))
}

function publishAsync(folder: string, expected: string | null, next: StoredFile): Promise<boolean> {
  const path = botToolCredentialsPath(folder)
  const serialized = serializeStoredFile(next)
  return inCredentialFileOrder(path, async () => {
    const unchanged = async () => (await readFileTextAsync(path)) === expected
    if (serialized === null) {
      if (!(await unchanged())) {
        return false
      }
      await rm(path, { force: true })
      return true
    }
    let published = false
    await stageCredentialFile(path, serialized, {
      durable: true,
      createDirectory: true,
      shouldPublish: async () => (published = await unchanged())
    })
    return published
  })
}

/** Every credential of the bot that opens here, by id. `isWhole`: none was left out. */
export function readBotToolEntries(
  folder: string
): Promise<{ entries: Record<string, Entry>; isWhole: boolean }> {
  return botToolCredentialsTransaction(folder, async () => {
    const text = await readFileTextAsync(botToolCredentialsPath(folder))
    const all = Object.entries(parseStoredFile(folder, text).stored)
    const open = all.flatMap(([id, { entry }]) => (entry ? [[id, entry] as const] : []))
    return { entries: Object.fromEntries(open), isWhole: open.length === all.length }
  })
}

/** Forgets only these. What can't be read here stays as it is. */
export function forgetBotToolEntries(folder: string, ids: readonly string[]): Promise<void> {
  return botToolCredentialsTransaction(folder, async () => {
    const text = await readFileTextAsync(botToolCredentialsPath(folder))
    const file = parseStoredFile(folder, text)
    const its = ids.filter((id) => Object.hasOwn(file.stored, id))
    if (its.length === 0) {
      return
    }
    its.forEach((id) => delete file.stored[id])
    if (!(await publishAsync(folder, text, file))) {
      throw new Error('bot_move_changed')
    }
    announceBotToolCredentialsEnded(folder, its)
  })
}

/** Saves what a bot brought from another computer. What somebody signed in to here since then stays. */
export function keepBotToolEntries(folder: string, entries: Record<string, Entry>): Promise<void> {
  return botToolCredentialsTransaction(folder, async () => {
    const text = await readFileTextAsync(botToolCredentialsPath(folder))
    const file = parseStoredFile(folder, text)
    const kept = Object.entries(entries).filter(([id]) => {
      const here = entryOf(file.stored, id)
      return !here || (here.kind === 'oauth' && !oauthOf(here)?.record.tokens)
    })
    if (kept.length === 0) {
      return
    }
    refuseUnsealedSecrets(true)
    for (const [id, entry] of kept) {
      const here = oauthOf(entryOf(file.stored, id))
      file.stored[id] = sealEntry(
        folder,
        id,
        entry.kind === 'oauth' && here
          ? // A sign-in of its own, so nothing still open here counts as part of it.
            { ...entry, grant: Math.max(entry.grant, here.grant + 1), revision: here.revision + 1 }
          : entry
      )
    }
    if (!(await publishAsync(folder, text, file))) {
      throw new Error('bot_move_changed')
    }
    announceBotToolSignInChanged(folder)
  })
}

/** Serialized in the folder's transaction and file order. */
export function forgetBotToolCredentialsAsync(folder: string): Promise<BotToolOAuthEntry[]> {
  return botToolCredentialsTransaction(folder, () => {
    const path = botToolCredentialsPath(folder)
    return inCredentialFileOrder(path, async () => {
      let ids: string[] = []
      let entries: BotToolOAuthEntry[] = []
      try {
        const stored = parseStoredFile(folder, await readFileTextAsync(path)).stored
        ids = Object.keys(stored)
        entries = Object.values(stored).flatMap((slot) => {
          const read = oauthOf(slot.entry)
          return read ? [read] : []
        })
      } catch {
        // An unreadable file still goes; there's nothing in it to revoke.
      }
      await rm(path, { force: true })
      announceBotToolCredentialsEnded(folder, ids)
      return entries
    })
  })
}
