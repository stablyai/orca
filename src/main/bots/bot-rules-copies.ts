// The Tools and Rules texts this host gave bot chats, by key, and which one each chat's provider
// conversation holds, so a later update can send only the lines that changed since that opening.
// A copy that is missing, damaged, or ambiguous for the target only makes that update send the
// whole text.
import { join } from 'node:path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { BotHomeFilesystem } from './bot-home'

/** Copies no chat was opened with, newest first; each is about 35 KB. */
const KEPT_COPIES = 100
/** Chats whose opening is remembered, newest first; each is one or two keys. */
const KEPT_SESSIONS = 1_000

/** Only Orca's own keys name a file, so a record's key never reaches another path. */
const isKey = (key: string): boolean => /^[0-9a-f]{64}$/.test(key)
const isSessionId = (id: string): boolean => /^[A-Za-z0-9_-]{1,128}$/.test(id)

/** What this host knows of the prompt a session's provider conversation holds:
 *  - `resumed === null`: definitely `opened`.
 *  - `resumed !== null`: either `opened` or `resumed` (a resumed launch passed `resumed` to an
 *    agent that can replace its opening prompt at resume or compaction). */
export type BotRulesOpening = { opened: string; resumed: string | null }

export type BotRulesCopies = {
  /** Saves `text` under `key`; an existing copy stays as it is. */
  keep: (key: string, text: string) => Promise<void>
  /** The copy saved under `key`, unchecked; null when there is none. */
  read: (key: string) => Promise<string | null>
  /** The session's provider conversation was opened (or rebuilt) with the text under `key`. */
  opened: (sessionId: string, key: string) => Promise<void>
  /** The session resumed with `key` on an agent that can replace its opening prompt on resume or
   *  compaction. Keeps `{ opened, resumed: null }` when `key === opened`, narrows to
   *  `{ opened, resumed: key }` on the first different key, and forgets the opening if a later
   *  resume passes another key. */
  resumed: (sessionId: string, key: string) => Promise<void>
  /** Removes any remembered opening for `sessionId`. */
  forget: (sessionId: string) => Promise<void>
  /** What this host knows of the prompt `sessionId` holds; null when unknown. */
  opening: (sessionId: string) => Promise<BotRulesOpening | null>
}

/** Where this host keeps them, outside every bot's home. */
export function botRulesCopiesFolder(): string {
  return join(getProfileUserDataPath(), 'bot-rules-copies')
}

export const NO_BOT_RULES_COPIES: BotRulesCopies = {
  keep: async () => {},
  read: async () => null,
  opened: async () => {},
  resumed: async () => {},
  forget: async () => {},
  opening: async () => null
}

function parseOpening(raw: string | null): BotRulesOpening | null {
  if (raw === null) {
    return null
  }
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 1 && isKey(lines[0])) {
    return { opened: lines[0], resumed: null }
  }
  if (lines.length === 2 && isKey(lines[0]) && isKey(lines[1]) && lines[0] !== lines[1]) {
    return { opened: lines[0], resumed: lines[1] }
  }
  return null
}

export function createBotRulesCopies(
  fs: Pick<
    BotHomeFilesystem,
    'readText' | 'writeText' | 'listNames' | 'statFile' | 'makeDirectory' | 'removeTree'
  >,
  folder: string
): BotRulesCopies {
  const sessions = join(folder, 'sessions')
  const path = (key: string): string => join(folder, `${key}.md`)
  const inFlightKeep = new Map<string, Promise<void>>()
  const sessionPending = new Map<string, Promise<unknown>>()
  // Fail closed in memory if recording a resume/forget transition fails, so a stale disk file is
  // never trusted until a fresh `opened` succeeds.
  const untrusted = new Set<string>()
  const enqueueSession = (sessionId: string, run: () => Promise<void>): Promise<void> => {
    const prev = sessionPending.get(sessionId) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(run)
    sessionPending.set(sessionId, next)
    const clear = (): void => {
      if (sessionPending.get(sessionId) === next) {
        sessionPending.delete(sessionId)
      }
    }
    void next.then(clear, clear)
    return next
  }
  const newestFirst = async (dir: string, names: string[]) =>
    (
      await Promise.all(
        names.map(async (name) => ({
          name,
          mtimeMs: (await fs.statFile(join(dir, name)))?.mtimeMs ?? 0
        }))
      )
    ).toSorted((a, b) => b.mtimeMs - a.mtimeMs)
  const readOpening = async (sessionId: string): Promise<BotRulesOpening | null> =>
    isSessionId(sessionId) ? parseOpening(await fs.readText(join(sessions, sessionId))) : null
  /** Past the bound, the oldest go; a copy a remembered chat was opened with stays. */
  const prune = async (): Promise<void> => {
    const names = (await fs.listNames(folder)).filter((name) => name.endsWith('.md'))
    if (names.length <= KEPT_COPIES) {
      return
    }
    const entries = await Promise.all((await fs.listNames(sessions)).map((id) => readOpening(id)))
    const opened = new Set(entries.flatMap((entry) => (entry ? [entry.opened] : [])))
    const loose = (await newestFirst(folder, names)).filter(
      ({ name }) => !opened.has(name.slice(0, -'.md'.length))
    )
    await Promise.all(loose.slice(KEPT_COPIES).map(({ name }) => fs.removeTree(join(folder, name))))
  }
  const pruneSessions = async (): Promise<void> => {
    const ids = await fs.listNames(sessions)
    if (ids.length > KEPT_SESSIONS) {
      const old = (await newestFirst(sessions, ids)).slice(KEPT_SESSIONS)
      await Promise.all(old.map(({ name }) => fs.removeTree(join(sessions, name))))
    }
  }
  return {
    keep: async (key, text) => {
      if (!isKey(key)) {
        return
      }
      const pending = inFlightKeep.get(key)
      if (pending) {
        await pending
        return
      }
      const write = (async () => {
        await fs.makeDirectory(folder)
        if (await fs.writeText(path(key), text, { exclusive: true })) {
          void prune().catch(() => {})
        }
      })()
      inFlightKeep.set(key, write)
      try {
        await write
      } finally {
        if (inFlightKeep.get(key) === write) {
          inFlightKeep.delete(key)
        }
      }
    },
    read: async (key) => {
      if (!isKey(key)) {
        return null
      }
      await inFlightKeep.get(key)?.catch(() => {})
      return fs.readText(path(key))
    },
    opened: (sessionId, key) =>
      !isKey(key) || !isSessionId(sessionId)
        ? Promise.resolve()
        : enqueueSession(sessionId, async () => {
            const current = await readOpening(sessionId)
            if (current?.opened === key && current.resumed === null) {
              untrusted.delete(sessionId)
              return
            }
            await fs.makeDirectory(sessions)
            await fs.writeText(join(sessions, sessionId), key)
            untrusted.delete(sessionId)
            void pruneSessions().catch(() => {})
          }),
    resumed: (sessionId, key) =>
      !isKey(key) || !isSessionId(sessionId)
        ? Promise.resolve()
        : enqueueSession(sessionId, async () => {
            if (untrusted.has(sessionId)) {
              return
            }
            const current = await readOpening(sessionId)
            if (!current) {
              return
            }
            if (current.resumed === null) {
              if (current.opened === key) {
                return
              }
              try {
                await fs.makeDirectory(sessions)
                await fs.writeText(join(sessions, sessionId), `${current.opened}\n${key}`)
              } catch (error) {
                untrusted.add(sessionId)
                throw error
              }
              return
            }
            if (current.resumed === key) {
              return
            }
            try {
              await fs.removeTree(join(sessions, sessionId))
            } catch (error) {
              untrusted.add(sessionId)
              throw error
            }
          }),
    forget: (sessionId) =>
      !isSessionId(sessionId)
        ? Promise.resolve()
        : enqueueSession(sessionId, async () => {
            try {
              await fs.removeTree(join(sessions, sessionId))
            } catch (error) {
              untrusted.add(sessionId)
              throw error
            }
          }),
    opening: async (sessionId) => {
      if (!isSessionId(sessionId)) {
        return null
      }
      await sessionPending.get(sessionId)?.catch(() => {})
      return untrusted.has(sessionId) ? null : readOpening(sessionId)
    }
  }
}
