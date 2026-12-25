// The Tools and Rules texts this host gave bot chats, by key, and which one each chat's provider
// conversation holds, so a later update can send only the lines that changed since that opening.
// A copy that is missing, damaged, or ambiguous for the target only makes that update send the
// whole text.
import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { BotHomeFilesystem } from '../workspaces/bot-home'

/** Copies no chat was opened with, newest first; each is about 11 KB. */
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

/** What a record holds once it could not be removed: no key, so `parseOpening` reads it as unknown. */
const INVALIDATED_RECORD = 'invalidated\n'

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

type SessionRecordRead =
  | { kind: 'present'; opening: BotRulesOpening | null }
  | { kind: 'absent' }
  | { kind: 'error' }

export function createBotRulesCopies(
  fs: Pick<
    BotHomeFilesystem,
    | 'readText'
    | 'writeText'
    | 'replaceBytes'
    | 'fileMissing'
    | 'listNames'
    | 'statFile'
    | 'makeDirectory'
    | 'removeTree'
  >,
  folder: string
): BotRulesCopies {
  const sessions = join(folder, 'sessions')
  const path = (key: string): string => join(folder, `${key}.md`)
  const sessionPath = (sessionId: string): string => join(sessions, sessionId)
  const inFlightKeep = new Map<string, Promise<void>>()
  const sessionPending = new Map<string, Promise<unknown>>()
  // Last-resort in-memory fail-closed guard when even deleting a stale session file fails.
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
    isSessionId(sessionId) ? parseOpening(await fs.readText(sessionPath(sessionId))) : null
  const readSessionRecord = async (sessionId: string): Promise<SessionRecordRead> => {
    const file = sessionPath(sessionId)
    const raw = await fs.readText(file)
    if (raw !== null) {
      return { kind: 'present', opening: parseOpening(raw) }
    }
    return (await fs.fileMissing(file)) ? { kind: 'absent' } : { kind: 'error' }
  }
  // Remove any stale baseline on disk before replacing it so a failed write never leaves the old
  // single-key record trusted after a restart. If the removal fails, overwrite the record with one
  // that names no key, which reads as unknown after a restart too. Only when that fails as well does
  // the stale record stay on disk, and then only this process knows not to trust it.
  const invalidateDisk = async (sessionId: string): Promise<void> => {
    try {
      await fs.removeTree(sessionPath(sessionId))
    } catch (error) {
      try {
        await fs.replaceBytes(sessionPath(sessionId), Buffer.from(INVALIDATED_RECORD, 'utf8'))
      } catch {
        untrusted.add(sessionId)
        throw error
      }
    }
  }
  // Durable temp-file + rename write prevents a half-written "A\n" from parsing as exact {A, null}.
  const writeSessionRecord = async (sessionId: string, content: string): Promise<void> => {
    try {
      await fs.makeDirectory(sessions)
      await fs.replaceBytes(sessionPath(sessionId), Buffer.from(content, 'utf8'))
    } catch (error) {
      untrusted.add(sessionId)
      throw error
    }
  }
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
            const current = await readSessionRecord(sessionId)
            if (
              current.kind === 'present' &&
              current.opening?.opened === key &&
              current.opening.resumed === null
            ) {
              untrusted.delete(sessionId)
              return
            }
            if (current.kind !== 'absent') {
              await invalidateDisk(sessionId)
            }
            await writeSessionRecord(sessionId, key)
            untrusted.delete(sessionId)
            void pruneSessions().catch(() => {})
          }),
    resumed: (sessionId, key) =>
      !isKey(key) || !isSessionId(sessionId)
        ? Promise.resolve()
        : enqueueSession(sessionId, async () => {
            const current = await readSessionRecord(sessionId)
            if (untrusted.has(sessionId)) {
              if (current.kind !== 'absent') {
                await invalidateDisk(sessionId)
              }
              return
            }
            if (current.kind === 'absent') {
              return
            }
            if (current.kind === 'error' || !current.opening) {
              await invalidateDisk(sessionId)
              return
            }
            const { opened, resumed } = current.opening
            if (resumed === null) {
              if (opened === key) {
                return
              }
              await invalidateDisk(sessionId)
              await writeSessionRecord(sessionId, `${opened}\n${key}`)
              return
            }
            if (resumed === key) {
              return
            }
            await invalidateDisk(sessionId)
          }),
    forget: (sessionId) =>
      !isSessionId(sessionId)
        ? Promise.resolve()
        : enqueueSession(sessionId, () => invalidateDisk(sessionId)),
    opening: async (sessionId) => {
      if (!isSessionId(sessionId)) {
        return null
      }
      await sessionPending.get(sessionId)?.catch(() => {})
      return untrusted.has(sessionId) ? null : readOpening(sessionId)
    }
  }
}
