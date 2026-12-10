// Local async JSON state for Feishu/Lark: active threads, seen people, and 7-day message_id dedup.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export const LARK_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const PRUNE_EVERY_INSERTS = 100

export type LarkThreadRecord = {
  appId: string
  threadId: string
  rootMessageId: string
  chatId: string
  botId: string
  createdAt: number
  updatedAt: number
}

export type LarkSeenPerson = {
  appId: string
  openId: string
  name: string
  lastSeenAt: number
}

const LarkThreadRecordSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string(),
    threadId: z.string(),
    rootMessageId: z.string(),
    chatId: z.string(),
    botId: z.string(),
    createdAt: z.number(),
    updatedAt: z.number()
  })
)

const LarkSeenPersonSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string(),
    openId: z.string(),
    name: z.string(),
    lastSeenAt: z.number()
  })
)

const LarkSeenMessageSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string(),
    messageId: z.string(),
    seenAt: z.number()
  })
)

const LarkStateSnapshotSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    threads: z.array(LarkThreadRecordSchema),
    seenPeople: z.array(LarkSeenPersonSchema),
    seenMessages: z.array(LarkSeenMessageSchema)
  })
)

function pairKey(appId: string, id: string): string {
  return `${appId}\0${id}`
}

function deleteForApp(map: Map<string, { appId: string }>, appId: string): boolean {
  let changed = false
  for (const [key, entry] of map) {
    if (entry.appId === appId) {
      map.delete(key)
      changed = true
    }
  }
  return changed
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export class LarkStateStore {
  private readonly filePath: string
  private readonly threads = new Map<string, LarkThreadRecord>()
  private readonly seenPeople = new Map<string, LarkSeenPerson>()
  private readonly seenMessages = new Map<
    string,
    { appId: string; messageId: string; seenAt: number }
  >()
  private insertsSincePrune = 0
  private dirty = false
  private closed = false
  private flushChain: Promise<void> = Promise.resolve()

  constructor(filePath: string = ':memory:') {
    this.filePath = filePath
  }

  async load(): Promise<void> {
    if (this.filePath === ':memory:') {
      return
    }
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if (isEnoent(error)) {
        return
      }
      console.warn('[lark] Failed to read state file:', error)
      return
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch (error) {
      console.warn('[lark] Ignoring corrupt state file:', error)
      return
    }
    const parsed = LarkStateSnapshotSchema.safeParse(parsedJson)
    if (!parsed.success) {
      console.warn('[lark] Ignoring invalid state file schema')
      return
    }
    for (const thread of parsed.data.threads) {
      this.threads.set(pairKey(thread.appId, thread.threadId), thread)
    }
    for (const person of parsed.data.seenPeople) {
      this.seenPeople.set(pairKey(person.appId, person.openId), person)
    }
    for (const seen of parsed.data.seenMessages) {
      this.seenMessages.set(pairKey(seen.appId, seen.messageId), seen)
    }
  }

  /** Returns true on first sight of `(appId, messageId)`, false on duplicate within 7-day TTL. */
  markMessageSeen(appId: string, messageId: string, now: number = Date.now()): boolean {
    const cutoff = now - LARK_SEEN_MESSAGE_TTL_MS
    const key = pairKey(appId, messageId)
    const existing = this.seenMessages.get(key)
    if (existing && existing.seenAt >= cutoff) {
      return false
    }
    this.seenMessages.set(key, { appId, messageId, seenAt: now })
    this.insertsSincePrune += 1
    if (this.insertsSincePrune >= PRUNE_EVERY_INSERTS) {
      this.insertsSincePrune = 0
      this.pruneSeenMessages(now)
    } else {
      this.schedulePersist()
    }
    return true
  }

  getLastInboundMessageAt(appId: string): number | undefined {
    let latest: number | undefined
    for (const entry of this.seenMessages.values()) {
      if (entry.appId === appId && (latest === undefined || entry.seenAt > latest)) {
        latest = entry.seenAt
      }
    }
    return latest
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
    if (t || p || m) {
      this.schedulePersist()
    }
  }

  async flush(): Promise<void> {
    if (this.dirty && this.filePath !== ':memory:') {
      this.enqueuePersist()
    }
    await this.flushChain
  }

  close(): void {
    this.closed = true
  }

  private schedulePersist(): void {
    if (this.filePath === ':memory:' || this.closed) {
      return
    }
    this.dirty = true
    this.enqueuePersist()
  }

  private enqueuePersist(): void {
    this.flushChain = this.flushChain
      .then(async () => {
        if (!this.dirty || this.filePath === ':memory:') {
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
