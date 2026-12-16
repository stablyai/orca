// A bot's own environment variables, sealed on the host outside its home folder so its agent never
// reads them from disk, and bound to that folder and bot so the file can't reach another bot.
import { createHash } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import * as z from 'zod'
import { inCredentialFileOrder, writeCredentialEnvelope } from '../credentials/credential-file-io'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isReservedBotEnvName, type BotEnvName, type BotEnvRow } from '../../shared/bots/bot-env'
import { canSeal, seal, unseal } from './bot-tool-credential-envelope'

const StoredFile = lazyZodSchema(() => z.object({ version: z.literal(1), sealed: z.string() }))
const SealedEnv = lazyZodSchema(() =>
  z.object({ folder: z.string(), botId: z.string(), env: z.record(z.string(), z.string()) })
)

/** Whose variables: the bot's home folder names the file, and its id rules out a deleted bot's. */
export type BotEnvOwner = { folder: string; botId: string }

let rootOverride: string | null = null

/** Tests point the store at a temporary folder. */
export function useBotEnvRoot(root: string | null): void {
  rootOverride = root
}

export const botEnvPath = (folder: string): string =>
  join(
    rootOverride ?? join(homedir(), '.orca', 'bot-env'),
    `${createHash('sha256').update(resolve(folder)).digest('hex').slice(0, 32)}.json`
  )

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** The bot's variables; empty when it has none. Throws when they don't open on this host. */
export async function readBotEnv({ folder, botId }: BotEnvOwner): Promise<Record<string, string>> {
  const text = await readText(botEnvPath(folder))
  if (text === null) {
    return {}
  }
  const opened = SealedEnv.safeParse(JSON.parse(unseal(StoredFile.parse(JSON.parse(text)).sealed)))
  if (!opened.success || opened.data.folder !== resolve(folder)) {
    throw new Error('saved variables belong to another bot')
  }
  // Left by a deleted bot whose home this one reuses: none of them are this bot's.
  return opened.data.botId === botId ? opened.data.env : {}
}

const namesOf = (env: Record<string, string>): BotEnvName[] =>
  Object.keys(env)
    .sort()
    .map((key) => ({ key, configured: true }))

export async function botEnvNames(owner: BotEnvOwner): Promise<BotEnvName[]> {
  return namesOf(await readBotEnv(owner))
}

/** What a launch adds: never a name Orca sets itself, and nothing when the file can't be opened. */
export async function botLaunchEnv(owner: BotEnvOwner): Promise<Record<string, string>> {
  try {
    return Object.fromEntries(
      Object.entries(await readBotEnv(owner)).filter(([key]) => !isReservedBotEnvName(key))
    )
  } catch (error) {
    // Like an unreadable tools file, it never stops a chat starting.
    console.warn("[bots] the bot's environment variables could not be read", error)
    return {}
  }
}

/** Replaces the bot's variables with `rows`; a `keep` row carries its saved value over. `stillHere`
 *  is asked in turn with a deletion's removal, so a save queued behind it can't write the file back. */
export function saveBotEnv(
  owner: BotEnvOwner,
  rows: readonly BotEnvRow[],
  stillHere: () => boolean = () => true
): Promise<BotEnvName[]> {
  // One save at a time per bot, so a save never writes over one that read the same file.
  const { folder, botId } = owner
  return inCredentialFileOrder(botEnvPath(folder), async () => {
    if (!stillHere()) {
      throw new Error('This bot is being deleted.')
    }
    const current = rows.some((row) => 'keep' in row) ? await readBotEnv(owner) : {}
    const next: Record<string, string> = {}
    for (const row of rows) {
      if ('keep' in row) {
        if (!Object.hasOwn(current, row.key)) {
          throw new Error(`${row.key} has no saved value. Enter one.`)
        }
        next[row.key] = current[row.key]!
      } else {
        next[row.key] = row.value
      }
    }
    const path = botEnvPath(folder)
    if (Object.keys(next).length === 0) {
      await rm(path, { force: true })
      return []
    }
    // Without a keyring the values would sit in a file anyone with the user's access could read.
    if (!canSeal()) {
      throw new Error(
        'Orca can’t lock saved variables on this computer because it has no system keyring, so it won’t save them.'
      )
    }
    const sealed = seal(JSON.stringify({ folder: resolve(folder), botId, env: next }))
    await writeCredentialEnvelope(path, `${JSON.stringify({ version: 1, sealed }, null, 2)}\n`)
    return namesOf(next)
  })
}

/** A deleted bot's variables. */
export function forgetBotEnv(folder: string): Promise<void> {
  const path = botEnvPath(folder)
  return inCredentialFileOrder(path, () => rm(path, { force: true }))
}
