// Which bot chats already used their memory save for the current context window, kept on the host
// across restarts so a restart can never start a second save in the same window. Written only when
// an attempt is admitted or a measured drop re-arms a chat: a few times a week per busy bot.
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { BotMemorySaveWindowState } from '../../shared/bots/bot-memory-save-window'

const LEDGER_FILE = 'bot-memory-save-windows.json'
/** Chats remembered; past this the oldest disarmed ones go, which only allows one extra save each. */
export const BOT_MEMORY_SAVE_LEDGER_LIMIT = 2_000

type Entry = { armed: boolean; at: number }

export type BotMemorySaveLedger = {
  /** Null while the file can't be read: then no save starts, so none can repeat. */
  read: (sessionId: string) => Promise<BotMemorySaveWindowState | null>
  write: (sessionId: string, state: BotMemorySaveWindowState) => Promise<void>
}

export type BotMemorySaveLedgerFile = {
  load: () => Promise<string | null>
  save: (text: string) => Promise<void>
}

const ledgerSchema = lazyZodSchema(() =>
  z.record(z.string(), z.object({ armed: z.boolean(), at: z.number() }))
)

function parse(text: string | null): Map<string, Entry> | null {
  if (text === null) {
    return new Map()
  }
  try {
    const parsed = ledgerSchema.safeParse(JSON.parse(text))
    return parsed.success ? new Map(Object.entries(parsed.data)) : null
  } catch {
    return null
  }
}

/** After a failed or unparseable read, how long reads answer null (no save) before reading again. */
export const BOT_MEMORY_SAVE_LEDGER_RETRY_MS = 60_000

/** Read once, then kept in memory. A change is persisted first and only then becomes the state:
 *  a failed write leaves memory as the file is, so a later write never carries it along. */
export function createBotMemorySaveLedger(
  file: BotMemorySaveLedgerFile,
  now: () => number = Date.now
): BotMemorySaveLedger {
  let committed: Map<string, Entry> | null = null
  let loading: Promise<Map<string, Entry> | null> | null = null
  let failedAt: number | null = null
  const entries = async (): Promise<Map<string, Entry> | null> => {
    if (committed) {
      return committed
    }
    if (failedAt !== null && now() - failedAt < BOT_MEMORY_SAVE_LEDGER_RETRY_MS) {
      return null
    }
    loading ??= file
      .load()
      .then(parse)
      .catch(() => null)
      .then((map) => {
        loading = null
        committed ??= map
        failedAt = map ? null : now()
        return committed
      })
    return loading
  }
  let writes: Promise<void> = Promise.resolve()
  return {
    read: async (sessionId) => {
      const map = await entries()
      return map ? { armed: map.get(sessionId)?.armed ?? true } : null
    },
    write: (sessionId, state) => {
      // In order, each from the state the previous one left; one failed write never blocks the next.
      const write = writes
        .catch(() => {})
        .then(async () => {
          const map = await entries()
          if (!map) {
            throw new Error('bot_memory_save_ledger_unreadable')
          }
          const next = new Map(map)
          next.delete(sessionId)
          next.set(sessionId, { armed: state.armed, at: now() })
          // Insertion order is age order: the oldest entries go first.
          for (const key of next.keys()) {
            if (next.size <= BOT_MEMORY_SAVE_LEDGER_LIMIT) {
              break
            }
            next.delete(key)
          }
          await file.save(JSON.stringify(Object.fromEntries(next)))
          committed = next
        })
      writes = write
      return write
    }
  }
}

/** Written beside the target and renamed over it, so a crash leaves the old file or the new one. */
async function writeAtomically(path: string, text: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, text, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export function botMemorySaveLedgerFile(userDataPath: string): BotMemorySaveLedgerFile {
  const path = join(userDataPath, LEDGER_FILE)
  return {
    load: async () => {
      try {
        return await readFile(path, 'utf8')
      } catch (error) {
        if (isMissingFile(error)) {
          return null
        }
        throw error
      }
    },
    save: (text) => writeAtomically(path, text)
  }
}
