// What outlives a restart for chats that close themselves: Keep open, against the item set it was
// pressed for; which chats Orca closed (so their rows reopen in place); and when each chat's last reply
// ended and a window last showed it. One file beside the profile, read once and written in order, off
// the main thread's critical path.
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export function botChatAutoCloseMarksFile(userDataPath: string): string {
  return join(userDataPath, 'bot-chat-auto-close.json')
}

const times = () => z.record(z.string(), z.number()).catch({})

const MarksSchema = lazyZodSchema(() =>
  z.object({
    // A bare stamp is the first file's form; it reads as kept now.
    kept: z
      .record(z.string(), z.union([z.object({ stamp: z.string(), at: z.number() }), z.string()]))
      .catch({}),
    closed: times(),
    replyEnded: times(),
    seen: times()
  })
)

type Kept = { stamp: string; at: number }

type Marks = {
  kept: Record<string, Kept>
  closed: Record<string, number>
  replyEnded: Record<string, number>
  seen: Record<string, number>
}

const EMPTY: Marks = { kept: {}, closed: {}, replyEnded: {}, seen: {} }

/** A mark untouched this long is dropped: a chat this quiet is long settled one way or the other. */
export const BOT_CHAT_MARK_AGE_MS = 30 * 24 * 60 * 60_000

/** Past this many of a kind, the least recently touched go first; far more chats than a person keeps. */
const MARKS_MAX = 5_000

/** Kept open for whatever the chat's items read next: a reopen whose items could not be read. */
export const KEPT_FOR_NEXT_READ = ''

export type BotChatAutoCloseMarksIo = {
  read: () => Promise<string | null>
  write: (text: string) => Promise<void>
}

/** The path resolves on first use: the runtime is built before the profile directory is known. */
export function botChatAutoCloseMarksFileIo(path: () => string): BotChatAutoCloseMarksIo {
  return {
    read: async () => {
      try {
        return await readFile(path(), 'utf8')
      } catch {
        return null
      }
    },
    // Whole or not at all: a crash mid-write leaves the last file.
    write: async (text) => {
      const target = path()
      const staged = `${target}.${process.pid}.tmp`
      await writeFile(staged, text, { mode: 0o600 })
      await rename(staged, target)
    }
  }
}

/** Drops marks older than the age limit, then the oldest past the cap. */
function pruned<V>(record: Record<string, V>, at: (value: V) => number, now: number) {
  const entries = Object.entries(record)
    .filter(([, value]) => now - at(value) < BOT_CHAT_MARK_AGE_MS)
    .sort(([, a], [, b]) => at(a) - at(b))
  return Object.fromEntries(entries.slice(-MARKS_MAX))
}

function with_<V>(record: Record<string, V>, key: string, value: V | null): Record<string, V> {
  const next = { ...record }
  if (value === null) {
    delete next[key]
  } else {
    next[key] = value
  }
  return next
}

function parseMarks(text: string | null, now: number): Marks {
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  const read = MarksSchema.safeParse(parsed)
  if (!read.success) {
    return EMPTY
  }
  const kept: Record<string, Kept> = {}
  for (const [key, value] of Object.entries(read.data.kept)) {
    kept[key] = typeof value === 'string' ? { stamp: value, at: now } : value
  }
  return { ...read.data, kept }
}

export class BotChatAutoCloseMarks {
  private marks: Marks = EMPTY
  private loading: Promise<void> | null = null
  private writing: Promise<boolean> = Promise.resolve(true)

  constructor(
    private readonly io: BotChatAutoCloseMarksIo,
    private readonly now: () => number = Date.now
  ) {}

  /** Reads the file once; every change waits for it, so none is written over the saved marks. */
  ready(): Promise<void> {
    this.loading ??= this.io
      .read()
      .then((text) => {
        this.marks = parseMarks(text, this.now())
      })
      .catch((error: unknown) => console.warn('[bots] could not read chat close marks', error))
    return this.loading
  }

  /** Writes land in order, each holding every change so far; true once this one is on disk. A failed
   *  write keeps the change in memory, and the next write carries it. */
  private save(next: Marks): Promise<boolean> {
    const now = this.now()
    this.marks = {
      kept: pruned(next.kept, (kept) => kept.at, now),
      closed: pruned(next.closed, (at) => at, now),
      replyEnded: pruned(next.replyEnded, (at) => at, now),
      seen: pruned(next.seen, (at) => at, now)
    }
    const text = JSON.stringify(this.marks)
    this.writing = this.writing.then(() =>
      this.io.write(text).then(
        () => true,
        (error: unknown) => {
          console.warn('[bots] could not save chat close marks', error)
          return false
        }
      )
    )
    return this.writing
  }

  /** The item stamp Keep open was pressed against, if any; `KEPT_FOR_NEXT_READ` keeps the next read. */
  keptStamp(key: string): string | null {
    return this.marks.kept[key]?.stamp ?? null
  }

  /** Keep open for `stamp`; false, and nothing kept, when it can't be saved, so no device shows a keep
   *  that a restart would forget. */
  async setKept(key: string, stamp: string | null): Promise<boolean> {
    const before = this.marks.kept[key] ?? null
    if (before?.stamp === stamp && (stamp === null || this.now() - before.at < DAY_MS)) {
      return true
    }
    const saved = await this.save({
      ...this.marks,
      kept: with_(this.marks.kept, key, stamp === null ? null : { stamp, at: this.now() })
    })
    if (!saved && stamp !== null) {
      this.marks = { ...this.marks, kept: with_(this.marks.kept, key, before) }
    }
    return saved
  }

  /** When Orca closed the chat, while it stays closed. */
  closedAt(key: string): number | null {
    return this.marks.closed[key] ?? null
  }

  setClosed(key: string, at: number | null): Promise<boolean> {
    if ((this.marks.closed[key] ?? null) === at) {
      return Promise.resolve(true)
    }
    return this.save({ ...this.marks, closed: with_(this.marks.closed, key, at) })
  }

  /** Reopening writes Keep open in the same save, so nothing re-arms the chat before the item set changes. */
  reopened(key: string, stamp: string): Promise<boolean> {
    return this.save({
      ...this.marks,
      kept: with_(this.marks.kept, key, { stamp, at: this.now() }),
      closed: with_(this.marks.closed, key, null)
    })
  }

  /** The chat's agent finished a turn: its reply is unread until a window shows the chat after it. */
  replyEnded(key: string, at: number): Promise<boolean> {
    return this.save({ ...this.marks, replyEnded: with_(this.marks.replyEnded, key, at) })
  }

  /** A window showed the chat. */
  shown(key: string, at: number): Promise<boolean> {
    return this.save({ ...this.marks, seen: with_(this.marks.seen, key, at) })
  }

  /** Seen once a window showed the chat at or after its last reply; unknown until a window has shown
   *  it at all (a chat from before this, say), which keeps it open. */
  replySeen(key: string): 'seen' | 'unread' | 'unknown' {
    const seen = this.marks.seen[key]
    if (seen === undefined) {
      return 'unknown'
    }
    const ended = this.marks.replyEnded[key]
    return ended === undefined || seen >= ended ? 'seen' : 'unread'
  }

  /** Every queued write has landed. */
  async flushed(): Promise<void> {
    await this.writing
  }
}

const DAY_MS = 24 * 60 * 60_000
