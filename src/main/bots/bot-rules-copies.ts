// The Tools and Rules texts this host gave bot chats, by key, and which one each chat's provider
// conversation was opened with, so a later update can send only the lines that changed since that
// opening. A copy that is missing or damaged only makes that update send the whole text.
import { join } from 'node:path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { BotHomeFilesystem } from './bot-home'

/** Copies no chat was opened with, newest first; each is about 35 KB. */
const KEPT_COPIES = 100
/** Chats whose opening is remembered, newest first; each is one key. */
const KEPT_SESSIONS = 1_000

/** Only Orca's own keys name a file, so a record's key never reaches another path. */
const isKey = (key: string): boolean => /^[0-9a-f]{64}$/.test(key)
const isSessionId = (id: string): boolean => /^[A-Za-z0-9_-]{1,128}$/.test(id)

export type BotRulesCopies = {
  /** Saves `text` under `key`; an existing copy stays as it is. */
  keep: (key: string, text: string) => Promise<void>
  /** The copy saved under `key`, unchecked; null when there is none. */
  read: (key: string) => Promise<string | null>
  /** The session's provider conversation was opened with the text under `key`. */
  opened: (sessionId: string, key: string) => Promise<void>
  /** The key the session's provider conversation was opened with; null when unknown. */
  openedWith: (sessionId: string) => Promise<string | null>
}

/** Where this host keeps them, outside every bot's home. */
export function botRulesCopiesFolder(): string {
  return join(getProfileUserDataPath(), 'bot-rules-copies')
}

export const NO_BOT_RULES_COPIES: BotRulesCopies = {
  keep: async () => {},
  read: async () => null,
  opened: async () => {},
  openedWith: async () => null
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
  const newestFirst = async (dir: string, names: string[]) =>
    (
      await Promise.all(
        names.map(async (name) => ({
          name,
          mtimeMs: (await fs.statFile(join(dir, name)))?.mtimeMs ?? 0
        }))
      )
    ).toSorted((a, b) => b.mtimeMs - a.mtimeMs)
  const openedWith = async (sessionId: string): Promise<string | null> => {
    const key = isSessionId(sessionId) ? await fs.readText(join(sessions, sessionId)) : null
    return key !== null && isKey(key.trim()) ? key.trim() : null
  }
  /** Past the bound, the oldest go; a copy a remembered chat was opened with stays. */
  const prune = async (): Promise<void> => {
    const names = (await fs.listNames(folder)).filter((name) => name.endsWith('.md'))
    if (names.length <= KEPT_COPIES) {
      return
    }
    const opened = new Set(
      await Promise.all((await fs.listNames(sessions)).map((id) => openedWith(id)))
    )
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
      await fs.makeDirectory(folder)
      if (await fs.writeText(path(key), text, { exclusive: true })) {
        void prune().catch(() => {})
      }
    },
    read: async (key) => (isKey(key) ? fs.readText(path(key)) : null),
    opened: async (sessionId, key) => {
      if (!isKey(key) || !isSessionId(sessionId) || (await openedWith(sessionId)) === key) {
        return
      }
      await fs.makeDirectory(sessions)
      await fs.writeText(join(sessions, sessionId), key)
      void pruneSessions().catch(() => {})
    },
    openedWith
  }
}
