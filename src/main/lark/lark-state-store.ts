// Local async JSON state for Feishu/Lark: active threads, seen people, and 7-day message_id dedup.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  capForApp,
  deleteForApp,
  isEnoent,
  pairKey,
  parseSnapshot,
  type LarkSeenPerson,
  type LarkThreadRecord
} from './lark-state-codec'

export type { LarkSeenPerson, LarkThreadRecord }

export const LARK_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const PRUNE_EVERY_INSERTS = 100
const MAX_THREADS_PER_APP = 1_000
const MAX_SEEN_PEOPLE_PER_APP = 2_000
const MAX_SEEN_MESSAGES = 50_000
const DEFAULT_PERSIST_DEBOUNCE_MS = 500

export class LarkStateStore {
  private readonly filePath: string
  private readonly threads = new Map<string, LarkThreadRecord>()
  private readonly seenPeople = new Map<string, LarkSeenPerson>()
  private readonly seenMessages = new Map<
    string,
    { appId: string; messageId: string; seenAt: number }
  >()
  private readonly lastInboundByApp = new Map<string, number>()
  private insertsSincePrune = 0
  private dirty = false
  private closed = false
  // Nothing is written until a load succeeds, so an unreadable file is never overwritten.
  private loaded = false
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private flushChain: Promise<void> = Promise.resolve()
  private readonly persistDebounceMs: number

  constructor(filePath: string = ':memory:', options?: { persistDebounceMs?: number }) {
    this.filePath = filePath
    this.persistDebounceMs = options?.persistDebounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS
  }

  get path(): string {
    return this.filePath
  }

  async load(): Promise<void> {
    if (this.filePath === ':memory:') {
      return
    }
    await this.readSnapshot()
    if (this.loaded && this.dirty) {
      this.schedulePersist()
    }
  }

  private async readSnapshot(): Promise<void> {
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if (isEnoent(error)) {
        this.loaded = true
        return
      }
      console.warn('[lark] Failed to read state file; keeping it untouched:', error)
      return
    }
    const snapshot = parseSnapshot(raw)
    if (typeof snapshot === 'string') {
      // Preserve unreadable or newer-version state files instead of overwriting them.
      await rename(this.filePath, `${this.filePath}.${snapshot}.bak`)
      this.loaded = true
      return
    }
    for (const thread of snapshot.threads) {
      this.threads.set(pairKey(thread.appId, thread.threadId), thread)
    }
    for (const person of snapshot.seenPeople) {
      this.seenPeople.set(pairKey(person.appId, person.openId), person)
    }
    for (const seen of snapshot.seenMessages) {
      this.seenMessages.set(pairKey(seen.appId, seen.messageId), seen)
      const prev = this.lastInboundByApp.get(seen.appId)
      if (prev === undefined || seen.seenAt > prev) {
        this.lastInboundByApp.set(seen.appId, seen.seenAt)
      }
    }
    this.loaded = true
  }

  /** Returns true on first sight of `(appId, messageId)`, false on duplicate within 7-day TTL. */
  markMessageSeen(appId: string, messageId: string, now: number = Date.now()): boolean {
    const cutoff = now - LARK_SEEN_MESSAGE_TTL_MS
    const key = pairKey(appId, messageId)
    const existing = this.seenMessages.get(key)
    if (existing && existing.seenAt >= cutoff) {
      return false
    }
    this.seenMessages.delete(key)
    this.seenMessages.set(key, { appId, messageId, seenAt: now })
    const prevInbound = this.lastInboundByApp.get(appId)
    if (prevInbound === undefined || now > prevInbound) {
      this.lastInboundByApp.set(appId, now)
    }
    for (const oldest of this.seenMessages.keys()) {
      if (this.seenMessages.size <= MAX_SEEN_MESSAGES) {
        break
      }
      this.seenMessages.delete(oldest)
    }
    this.insertsSincePrune += 1
    this.schedulePersist()
    if (this.insertsSincePrune >= PRUNE_EVERY_INSERTS) {
      this.insertsSincePrune = 0
      this.pruneSeenMessages(now)
    }
    return true
  }

  getLastInboundMessageAt(appId: string): number | undefined {
    return this.lastInboundByApp.get(appId)
  }

  pruneSeenMessages(now: number = Date.now()): number {
    const cutoff = now - LARK_SEEN_MESSAGE_TTL_MS
    let removed = 0
    for (const [key, entry] of this.seenMessages) {
      if (entry.seenAt < cutoff) {
        this.seenMessages.delete(key)
        removed += 1
      }
    }
    if (removed > 0) {
      this.lastInboundByApp.clear()
      for (const entry of this.seenMessages.values()) {
        const prev = this.lastInboundByApp.get(entry.appId)
        if (prev === undefined || entry.seenAt > prev) {
          this.lastInboundByApp.set(entry.appId, entry.seenAt)
        }
      }
      this.schedulePersist()
    }
    return removed
  }

  recordSeenPerson(
    appId: string,
    openId: string,
    name: string = '',
    now: number = Date.now()
  ): void {
    const key = pairKey(appId, openId)
    const existing = this.seenPeople.get(key)
    this.seenPeople.set(key, {
      appId,
      openId,
      name: name !== '' ? name : (existing?.name ?? ''),
      lastSeenAt: now
    })
    capForApp(this.seenPeople, appId, MAX_SEEN_PEOPLE_PER_APP, (person) => person.lastSeenAt)
    this.schedulePersist()
  }

  listSeenPeople(appId: string): LarkSeenPerson[] {
    const out: LarkSeenPerson[] = []
    for (const entry of this.seenPeople.values()) {
      if (entry.appId === appId) {
        out.push({ ...entry })
      }
    }
    out.sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    return out
  }

  upsertThread(input: {
    appId: string
    threadId: string
    rootMessageId: string
    chatId: string
    botId: string
    now?: number
  }): void {
    const now = input.now ?? Date.now()
    const key = pairKey(input.appId, input.threadId)
    const existing = this.threads.get(key)
    this.threads.set(key, {
      appId: input.appId,
      threadId: input.threadId,
      rootMessageId: input.rootMessageId,
      chatId: input.chatId,
      botId: input.botId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    })
    capForApp(this.threads, input.appId, MAX_THREADS_PER_APP, (thread) => thread.updatedAt)
    this.schedulePersist()
  }

  findThread(
    appId: string,
    lookup: { threadId?: string; rootMessageId?: string }
  ): LarkThreadRecord | null {
    if (lookup.threadId) {
      const byThread = this.threads.get(pairKey(appId, lookup.threadId))
      if (byThread) {
        return { ...byThread }
      }
    }
    if (lookup.rootMessageId) {
      for (const entry of this.threads.values()) {
        if (entry.appId === appId && entry.rootMessageId === lookup.rootMessageId) {
          return { ...entry }
        }
      }
    }
    return null
  }

  listThreadsForApp(appId: string): LarkThreadRecord[] {
    const out: LarkThreadRecord[] = []
    for (const entry of this.threads.values()) {
      if (entry.appId === appId) {
        out.push({ ...entry })
      }
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt)
    return out
  }

  purgeApp(appId: string): void {
    const t = deleteForApp(this.threads, appId)
    const p = deleteForApp(this.seenPeople, appId)
    const m = deleteForApp(this.seenMessages, appId)
    this.lastInboundByApp.delete(appId)
    if (t || p || m) {
      this.schedulePersist()
    }
  }

  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (this.dirty && this.loaded) {
      this.enqueuePersist()
    }
    await this.flushChain
  }

  /** Writes what the debounce still holds, then stops persisting. */
  close(): void {
    void this.flush()
    this.closed = true
  }

  // Debounced: a busy tenant delivers every group message, and each one would rewrite the file.
  private schedulePersist(): void {
    if (this.filePath === ':memory:' || this.closed) {
      return
    }
    this.dirty = true
    if (this.persistTimer || !this.loaded) {
      return
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.enqueuePersist()
    }, this.persistDebounceMs)
    this.persistTimer.unref?.()
  }

  private enqueuePersist(): void {
    this.flushChain = this.flushChain
      .then(async () => {
        if (!this.dirty) {
          return
        }
        this.dirty = false
        await this.writeSnapshot()
      })
      .catch((error) => {
        console.warn('[lark] Failed to persist state file:', error)
      })
  }

  private async writeSnapshot(): Promise<void> {
    const payload = JSON.stringify({
      version: 1,
      threads: [...this.threads.values()],
      seenPeople: [...this.seenPeople.values()],
      seenMessages: [...this.seenMessages.values()]
    })
    const dir = dirname(this.filePath)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmpPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
      await rename(tmpPath, this.filePath)
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
