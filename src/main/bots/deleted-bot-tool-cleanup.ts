// A deleted bot's tool sign-ins, listed on disk before its delete runs and dropped once they're gone.
// A failure after the delete, or a crash, leaves the entry, and a later pass finishes it; a bot
// still here (a refused delete) is never touched.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { credentialsRoot } from './bot-tool-credentials'
import { forgetBotToolCredentialsAsync } from './bot-tool-credentials-async'
import { revokeBotToolSignIns } from './tool-oauth/bot-tool-oauth-revoke'
import { botToolRelay } from './tool-relay/bot-tool-relay'

/** The bot and the home folder its credentials are bound to. */
const Entry = lazyZodSchema(() => z.object({ botId: z.string().min(1), folder: z.string().min(1) }))
export type DeletedBotToolEntry = z.infer<typeof Entry>
const PendingFile = lazyZodSchema(() => z.object({ bots: z.array(Entry) }))

/** Beside the credential files, which are named by a hash and never `.list`. */
const pendingFile = (): string => join(credentialsRoot(), 'pending-deleted-bots.list')

export function pendingDeletedBotTools(): DeletedBotToolEntry[] {
  const file = pendingFile()
  if (!existsSync(file)) {
    return []
  }
  try {
    return PendingFile.parse(JSON.parse(readFileSync(file, 'utf8'))).bots
  } catch {
    return []
  }
}

function write(bots: DeletedBotToolEntry[]): void {
  const file = pendingFile()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ bots })}\n`, { mode: 0o600 })
}

/** Before the delete; a later entry for the same bot replaces an earlier one. */
export function listBotToolsForDeletion(entry: DeletedBotToolEntry): void {
  write([...pendingDeletedBotTools().filter((listed) => listed.botId !== entry.botId), entry])
}

export function dropDeletedBotTools(botId: string): void {
  const bots = pendingDeletedBotTools()
  if (bots.some((listed) => listed.botId === botId)) {
    write(bots.filter((listed) => listed.botId !== botId))
  }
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

/** Finishes every listed bot that's gone; one that fails stays for the next pass. */
export async function drainDeletedBotTools(
  live: (botId: string) => boolean,
  forget: (entry: DeletedBotToolEntry) => Promise<void> = forgetDeletedBotCredentials
): Promise<void> {
  for (const entry of pendingDeletedBotTools()) {
    if (live(entry.botId)) {
      continue
    }
    try {
      await forget(entry)
      dropDeletedBotTools(entry.botId)
    } catch (error) {
      console.warn(
        "[bots] a deleted bot's tool sign-ins could not be removed; trying again later",
        error
      )
    }
  }
}
