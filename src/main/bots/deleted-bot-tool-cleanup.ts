// A deleted bot's tool sign-ins, listed before its delete runs and dropped once they're gone or the
// delete didn't commit. A failure after the delete, or a crash, leaves the entry for a later pass.
// The list is this profile's, beside its bot catalog, so only the catalog that held the bot decides
// it is gone; a folder another bot now holds keeps its credentials.
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { forgetBotToolCredentialsAsync } from './bot-tool-credentials-async'
import { revokeBotToolSignIns } from './tool-oauth/bot-tool-oauth-revoke'
import { botToolRelay } from './tool-relay/bot-tool-relay'

/** The bot and the home folder its credentials are bound to. */
const Entry = lazyZodSchema(() => z.object({ botId: z.string().min(1), folder: z.string().min(1) }))
export type DeletedBotToolEntry = z.infer<typeof Entry>
const PendingFile = lazyZodSchema(() => z.object({ bots: z.array(Entry) }))

let fileOverride: string | null = null

/** Tests point the list at a temporary file. */
export function useDeletedBotToolCleanupFile(path: string | null): void {
  fileOverride = path
}

const pendingFile = (): string =>
  fileOverride ?? join(getProfileUserDataPath(), 'deleted-bot-tool-cleanup.json')

/** Bots whose delete is still running; a drain leaves them to it. */
const deleting = new Set<string>()

async function readPending(file: string): Promise<DeletedBotToolEntry[]> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  try {
    return PendingFile.parse(JSON.parse(text)).bots
  } catch (error) {
    // Kept aside for a person to read, rather than overwritten as if empty.
    const aside = `${file}.unreadable-${Date.now()}`
    await rename(file, aside)
    console.warn(
      `[bots] the deleted bots' sign-in cleanup list was unreadable; moved to ${aside}`,
      error
    )
    return []
  }
}

/** Read, change and replace the list in one step, the file swapped in whole and synced. */
function changePending(
  change: (bots: DeletedBotToolEntry[]) => DeletedBotToolEntry[] | null
): Promise<void> {
  const file = pendingFile()
  return inCredentialFileOrder(file, async () => {
    const next = change(await readPending(file))
    if (next) {
      await stageCredentialFile(file, `${JSON.stringify({ bots: next })}\n`, {
        durable: true,
        createDirectory: true
      })
    }
  })
}

export function pendingDeletedBotTools(): Promise<DeletedBotToolEntry[]> {
  const file = pendingFile()
  return inCredentialFileOrder(file, () => readPending(file))
}

/** Before the delete; a later entry for the same bot replaces an earlier one. */
export async function listBotToolsForDeletion(entry: DeletedBotToolEntry): Promise<void> {
  deleting.add(entry.botId)
  try {
    await changePending((bots) => [...bots.filter((listed) => listed.botId !== entry.botId), entry])
  } catch (error) {
    deleting.delete(entry.botId)
    throw error
  }
}

/** The bot's delete has settled, whichever way; a drain may take its entry from now on. */
export function endBotToolDeletion(botId: string): void {
  deleting.delete(botId)
}

export function dropDeletedBotTools(botId: string): Promise<void> {
  return changePending((bots) =>
    bots.some((listed) => listed.botId === botId)
      ? bots.filter((listed) => listed.botId !== botId)
      : null
  )
}

/** Removes the bot's kept grant, its saved values and its sign-ins; throws when the file stays. */
export async function forgetDeletedBotCredentials({
  botId,
  folder
}: DeletedBotToolEntry): Promise<void> {
  await botToolRelay
    .revoke(botId)
    .catch((error: unknown) =>
      console.warn("[bots] a deleted bot's kept tool grant could not be removed:", error)
    )
  revokeBotToolSignIns(await forgetBotToolCredentialsAsync(folder))
}

/** The bot a home's bot.json names, or null when the file is gone; an unreadable one throws. */
async function homeOwner(folder: string): Promise<string | null> {
  let text: string
  try {
    text = await readFile(join(folder, 'bot.json'), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
  const record: unknown = JSON.parse(text)
  return typeof record === 'object' &&
    record !== null &&
    'id' in record &&
    typeof record.id === 'string'
    ? record.id
    : null
}

/** This profile's bots: whether one is `botId`, and whether one's home is `folder`. */
export type BotToolCatalog = {
  hasBot: (botId: string) => boolean
  holdsFolder: (folder: string) => boolean
}

/** Finishes every listed bot that's gone; one that fails stays for the next pass. */
export async function drainDeletedBotTools(
  catalog: BotToolCatalog,
  forget: (entry: DeletedBotToolEntry) => Promise<void> = forgetDeletedBotCredentials
): Promise<void> {
  for (const entry of await pendingDeletedBotTools()) {
    if (deleting.has(entry.botId) || catalog.hasBot(entry.botId)) {
      continue
    }
    try {
      const owner = await homeOwner(entry.folder)
      // Its folder went with it and another bot made a home there: those credentials are the new bot's.
      if (!catalog.holdsFolder(entry.folder) && (owner === null || owner === entry.botId)) {
        await forget(entry)
      }
      await dropDeletedBotTools(entry.botId)
    } catch (error) {
      console.warn(
        "[bots] a deleted bot's tool sign-ins could not be removed; trying again later",
        error
      )
    }
  }
}
