// Lightweight persisted directory of WeCom users and groups a bot has seen.
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { isRecord } from '#shared/validation/record'
import { connectorStateFolder } from '../bots/core/profile-state-root'

export type WeComSeenUser = { userId: string; name?: string; lastSeenAt: number }
export type WeComSeenGroup = { chatId: string; name?: string; lastSeenAt: number }
export type WeComOwnerActivity = { lastDmAt?: number }
export type WeComReplyProgressEntry = { chunksSent: number; posted: boolean; updatedAt: number }

type PersistedShape = {
  version: 1
  bots: Record<
    string,
    { users: Record<string, WeComSeenUser>; groups: Record<string, WeComSeenGroup> }
  >
  progress?: Record<string, Record<string, WeComReplyProgressEntry>>
  ownerActivity?: Record<string, WeComOwnerActivity>
}

function parseRecordMap<T>(
  value: unknown,
  parseEntry: (entry: Record<string, unknown>) => T | null
): Record<string, T> {
  const out: Record<string, T> = {}
  if (!isRecord(value)) {
    return out
  }
  for (const [key, raw] of Object.entries(value)) {
    if (!isRecord(raw)) {
      continue
    }
    const entry = parseEntry(raw)
    if (entry !== null) {
      out[key] = entry
    }
  }
  return out
}

function parseSeenUser(raw: Record<string, unknown>): WeComSeenUser | null {
  return typeof raw.userId === 'string' && typeof raw.lastSeenAt === 'number'
    ? {
        userId: raw.userId,
        lastSeenAt: raw.lastSeenAt,
        ...(typeof raw.name === 'string' ? { name: raw.name } : {})
      }
    : null
}

function parseSeenGroup(raw: Record<string, unknown>): WeComSeenGroup | null {
  return typeof raw.chatId === 'string' && typeof raw.lastSeenAt === 'number'
    ? {
        chatId: raw.chatId,
        lastSeenAt: raw.lastSeenAt,
        ...(typeof raw.name === 'string' ? { name: raw.name } : {})
      }
    : null
}

function parseProgressEntry(raw: Record<string, unknown>): WeComReplyProgressEntry | null {
  return typeof raw.chunksSent === 'number' &&
    typeof raw.posted === 'boolean' &&
    typeof raw.updatedAt === 'number'
    ? { chunksSent: raw.chunksSent, posted: raw.posted, updatedAt: raw.updatedAt }
    : null
}

function parsePersistedState(parsed: Record<string, unknown>): PersistedShape | null {
  if (parsed.version !== 1 || !isRecord(parsed.bots)) {
    return null
  }
  const bots: PersistedShape['bots'] = {}
  for (const [botWid, rawBot] of Object.entries(parsed.bots)) {
    if (isRecord(rawBot)) {
      bots[botWid] = {
        users: parseRecordMap(rawBot.users, parseSeenUser),
        groups: parseRecordMap(rawBot.groups, parseSeenGroup)
      }
    }
  }
  const progress = isRecord(parsed.progress)
    ? Object.fromEntries(
        Object.entries(parsed.progress)
          .map(([k, v]) => [k, parseRecordMap(v, parseProgressEntry)] as const)
          .filter(([, v]) => Object.keys(v).length > 0)
      )
    : undefined
  const ownerActivity = isRecord(parsed.ownerActivity)
    ? Object.fromEntries(
        Object.entries(parsed.ownerActivity).flatMap(([botWid, v]) =>
          isRecord(v) && typeof v.lastDmAt === 'number' ? [[botWid, { lastDmAt: v.lastDmAt }]] : []
        )
      )
    : undefined
  return {
    version: 1,
    bots,
    ...(progress ? { progress } : {}),
    ...(ownerActivity ? { ownerActivity } : {})
  }
}

const MAX_SEEN_PER_KIND = 2_000
const MAX_PROGRESS_PER_BOT = 100
const PROGRESS_TTL_MS = 24 * 60 * 60_000

export const defaultWeComStatePath = (userDataPath?: string): string =>
  join(connectorStateFolder('wecom', userDataPath), 'state.json')

export class WeComStateStore {
  private readonly filePath: string
  private state: PersistedShape = { version: 1, bots: {} }
  private progressLoaded = false
  private loadPromise: Promise<void> | null = null
  private writeQueue: Promise<void> = Promise.resolve()
  private readonly pending = new Set<Promise<unknown>>()

  constructor(filePath: string = defaultWeComStatePath()) {
    this.filePath = filePath
  }

  load(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.loadFromDisk().catch((error: unknown) => {
        this.loadPromise = null
        throw error
      })
    }
    return this.loadPromise
  }

  private async loadFromDisk(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.filePath, 'utf8')
    } catch (error) {
      if (isFileMissing(error)) {
        // No file on disk means no saved progress yet (unlike an unreadable or corrupt file).
        this.progressLoaded = true
        return
      }
      throw error
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      const next = isRecord(parsed) ? parsePersistedState(parsed) : null
      if (next) {
        this.state = next
        this.progressLoaded = true
      }
    } catch {
      // Ignore unreadable directory state; directory is rebuilt from live traffic.
    }
  }

  private mutate<T>(fn: () => T, opts?: { progress?: boolean }): Promise<T> {
    const task = this.load().then(async () => {
      const result = fn()
      if (opts?.progress) {
        this.progressLoaded = true
      }
      await this.flush()
      return result
    })
    this.pending.add(task)
    void task.then(
      () => this.pending.delete(task),
      () => this.pending.delete(task)
    )
    return task
  }

  async whenIdle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled(this.pending)
    }
  }

  private flush(): Promise<void> {
    const snapshot = JSON.stringify(this.state)
    const tempPath = `${this.filePath}.${randomUUID()}.tmp`
    const next = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true })
        try {
          await writeFile(tempPath, snapshot, 'utf8')
          await rename(tempPath, this.filePath)
        } catch (error) {
          await unlink(tempPath).catch(() => undefined)
          throw error
        }
      })
    this.writeQueue = next
    return next
  }

  async noteUser(botWid: string, userId: string, name?: string, at = Date.now()): Promise<void> {
    if (!userId) {
      return
    }
    await this.mutate(() => {
      const bot = (this.state.bots[botWid] ??= { users: {}, groups: {} })
      const prev = bot.users[userId]
      bot.users[userId] = {
        userId,
        ...(name ? { name } : prev?.name ? { name: prev.name } : {}),
        lastSeenAt: Math.max(at, prev?.lastSeenAt ?? 0)
      }
      const keys = Object.keys(bot.users)
      if (keys.length > MAX_SEEN_PER_KIND) {
        keys
          .sort((a, b) => (bot.users[a]?.lastSeenAt ?? 0) - (bot.users[b]?.lastSeenAt ?? 0))
          .slice(0, keys.length - MAX_SEEN_PER_KIND)
          .forEach((k) => delete bot.users[k])
      }
    })
  }

  async noteGroup(botWid: string, chatId: string, at = Date.now()): Promise<void> {
    if (!chatId) {
      return
    }
    await this.mutate(() => {
      const bot = (this.state.bots[botWid] ??= { users: {}, groups: {} })
      const prev = bot.groups[chatId]
      bot.groups[chatId] = {
        chatId,
        ...(prev?.name ? { name: prev.name } : {}),
        lastSeenAt: Math.max(at, prev?.lastSeenAt ?? 0)
      }
    })
  }

  listUsers(botWid: string): WeComSeenUser[] {
    const bot = this.state.bots[botWid]
    return bot ? Object.values(bot.users) : []
  }

  noteOwnerDm(botWid: string, at: number): Promise<void> {
    return this.mutate(() => {
      const all = (this.state.ownerActivity ??= {})
      const prev = all[botWid]?.lastDmAt ?? 0
      all[botWid] = { lastDmAt: Math.max(at, prev) }
    })
  }

  lastOwnerDmAt(botWid: string): number | undefined {
    return this.state.ownerActivity?.[botWid]?.lastDmAt
  }

  listGroups(botWid: string): WeComSeenGroup[] {
    const bot = this.state.bots[botWid]
    return bot ? Object.values(bot.groups) : []
  }

  async listReplyProgress(botWid: string): Promise<Record<string, WeComReplyProgressEntry>> {
    // Progress recovery must never treat a failed disk read as empty progress; directory-only
    // failures still resolve in-memory progress without depending on a disk write.
    await this.load().catch(() => undefined)
    if (!this.progressLoaded) {
      // Retry the disk read in case a transient read/parse failure has since cleared.
      this.loadPromise = null
      await this.load().catch(() => undefined)
    }
    if (!this.progressLoaded) {
      throw new Error('wecom_progress_unreadable')
    }
    const bot = this.state.progress?.[botWid]
    if (!bot) {
      return {}
    }
    this.pruneProgress(botWid)
    return Object.fromEntries(Object.entries(bot).map(([key, entry]) => [key, { ...entry }]))
  }

  saveReplyProgress(
    botWid: string,
    answerKey: string,
    entry: { chunksSent: number; posted: boolean },
    now = Date.now()
  ): Promise<void> {
    return this.mutate(
      () => {
        const all = (this.state.progress ??= {})
        const bot = (all[botWid] ??= {})
        bot[answerKey] = { ...entry, updatedAt: now }
        this.pruneProgress(botWid, now)
      },
      { progress: true }
    )
  }

  clearReplyProgress(botWid: string, answerKey?: string): Promise<void> {
    return this.mutate(
      () => {
        if (!this.state.progress) {
          return
        }
        if (answerKey === undefined) {
          delete this.state.progress[botWid]
        } else {
          delete this.state.progress[botWid]?.[answerKey]
          if (Object.keys(this.state.progress[botWid] ?? {}).length === 0) {
            delete this.state.progress[botWid]
          }
        }
      },
      { progress: true }
    )
  }

  private pruneProgress(botWid: string, now = Date.now()): void {
    const bot = this.state.progress?.[botWid]
    if (!bot) {
      return
    }
    for (const [key, entry] of Object.entries(bot)) {
      if (now - entry.updatedAt > PROGRESS_TTL_MS) {
        delete bot[key]
      }
    }
    const keys = Object.keys(bot)
    if (keys.length > MAX_PROGRESS_PER_BOT) {
      keys
        .sort((a, b) => (bot[a]?.updatedAt ?? 0) - (bot[b]?.updatedAt ?? 0))
        .slice(0, keys.length - MAX_PROGRESS_PER_BOT)
        .forEach((key) => delete bot[key])
    }
  }

  purgeBot(botWid: string): Promise<void> {
    return this.mutate(() => {
      delete this.state.bots[botWid]
      if (this.state.progress) {
        delete this.state.progress[botWid]
      }
      if (this.state.ownerActivity) {
        delete this.state.ownerActivity[botWid]
      }
    }).then(() => undefined)
  }
}
