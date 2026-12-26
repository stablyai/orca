// Local async JSON state for Feishu/Lark: active threads, seen people, and 7-day message_id dedup.
import {
  capForApp,
  clonePendingStatusCard,
  deleteMatching,
  latestSeenAt,
  listForApp,
  pairKey,
  readSnapshotFile,
  serializeSnapshot,
  writeSnapshotFile,
  type LarkPendingStatusCard,
  type LarkSeenPerson,
  type LarkThreadRecord
} from './lark-state-codec'

export type { LarkPendingStatusCard, LarkThreadRecord }

export const LARK_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const PRUNE_EVERY_INSERTS = 100
const MAX_THREADS_PER_APP = 1_000
const MAX_SEEN_PEOPLE_PER_APP = 2_000
const MAX_SEEN_MESSAGES = 50_000
const MAX_PENDING_CARDS_PER_APP = 500
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

type LarkSeenMessage = { appId: string; messageId: string; seenAt: number }

export class LarkStateStore {
  private readonly filePath: string
  private readonly threads = new Map<string, LarkThreadRecord>()
  private readonly seenPeople = new Map<string, LarkSeenPerson>()
  private readonly seenMessages = new Map<string, LarkSeenMessage>()
  // A reply can name the card for as long as the app is connected.
  private readonly questionCards = new Map<string, { appId: string; messageId: string }>()
  private readonly pendingStatusCards = new Map<string, LarkPendingStatusCard>()
  private insertsSincePrune = 0
  private dirty = false
  private closed = false
  // Nothing is written until a load succeeds, so an unreadable file is never overwritten.
  private loaded = false
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private flushChain: Promise<void> = Promise.resolve()
  private lastWriteError: unknown = null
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
    const res = await readSnapshotFile(this.filePath)
    if (res.status === 'error') {
      return
    }
    if (res.status === 'ok') {
      const { threads, seenPeople, seenMessages, pendingStatusCards = [] } = res.snapshot
      threads.forEach((t) => this.threads.set(pairKey(t.appId, t.threadId), t))
      seenPeople.forEach((p) => this.seenPeople.set(pairKey(p.appId, p.openId), p))
      seenMessages.forEach((m) => this.seenMessages.set(pairKey(m.appId, m.messageId), m))
      res.snapshot.questionCards?.forEach((m) =>
        this.questionCards.set(pairKey(m.appId, m.messageId), m)
      )
      pendingStatusCards.forEach((c) =>
        this.pendingStatusCards.set(pairKey(c.appId, c.messageId), clonePendingStatusCard(c))
      )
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
    while (this.seenMessages.size > MAX_SEEN_MESSAGES) {
      this.seenMessages.delete(this.seenMessages.keys().next().value!)
    }
    this.insertsSincePrune += 1
    this.schedulePersist()
    if (this.insertsSincePrune >= PRUNE_EVERY_INSERTS) {
      this.insertsSincePrune = 0
      this.pruneSeenMessages(now)
    }
    return true
  }

  rememberQuestionCard(appId: string, messageId: string): Promise<void> {
    this.questionCards.set(pairKey(appId, messageId), { appId, messageId })
    // An in-flight post can outlast close(), which disables debounced writes.
    this.dirty = true
    return this.flush({ throwOnError: true })
  }

  wasQuestionCard = (appId: string, id: string) => this.questionCards.has(pairKey(appId, id))

  getLastInboundMessageAt = (appId: string) => latestSeenAt(this.seenMessages.values(), appId)

  pruneSeenMessages(now: number = Date.now()): number {
    const cutoff = now - LARK_SEEN_MESSAGE_TTL_MS
    const removed = deleteMatching(this.seenMessages, (entry) => entry.seenAt < cutoff)
    if (removed > 0) {
      this.schedulePersist()
    }
    return removed
  }

  recordSeenPerson(appId: string, openId: string, name = '', now = Date.now(), dm?: string): void {
    const key = pairKey(appId, openId)
    const existing = this.seenPeople.get(key)
    const dmChatId = dm ?? existing?.dmChatId
    this.seenPeople.set(key, {
      appId,
      openId,
      name: name !== '' ? name : (existing?.name ?? ''),
      lastSeenAt: now,
      ...(dmChatId ? { dmChatId } : {})
    })
    capForApp(this.seenPeople, appId, MAX_SEEN_PEOPLE_PER_APP, (person) => person.lastSeenAt)
    this.schedulePersist()
  }

  findSeenPersonName(appId: string, openId: string): string | undefined {
    return this.seenPeople.get(pairKey(appId, openId))?.name
  }

  listSeenPeople(appId: string): LarkSeenPerson[] {
    return listForApp(this.seenPeople.values(), appId, (entry) => entry.lastSeenAt)
  }

  upsertThread(
    input: Omit<LarkThreadRecord, 'createdAt' | 'updatedAt' | 'lastHandledCreateTime'> & {
      now?: number
    }
  ): void {
    const { now = Date.now(), ...fields } = input
    const key = pairKey(fields.appId, fields.threadId)
    const existing = this.threads.get(key)
    this.threads.set(key, {
      ...existing,
      ...fields,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    })
    capForApp(this.threads, fields.appId, MAX_THREADS_PER_APP, (thread) => thread.updatedAt)
    this.schedulePersist()
  }

  recordThreadHandled(
    appId: string,
    threadId: string,
    createTime: string | null | undefined,
    now = Date.now(),
    reset = false
  ): void {
    const key = pairKey(appId, threadId)
    const existing = this.threads.get(key)
    if (!existing) {
      return
    }
    if (createTime === null) {
      if (existing.lastHandledCreateTime) {
        const { lastHandledCreateTime: _cleared, ...rest } = existing
        this.threads.set(key, { ...rest, updatedAt: now })
        this.schedulePersist()
      }
      return
    }
    const nextMs = createTime?.trim() ? Number(createTime) : Number.NaN
    if (!Number.isFinite(nextMs)) {
      return
    }
    const prev = existing.lastHandledCreateTime
    const lastHandledCreateTime = !reset && prev && Number(prev) > nextMs ? prev : createTime
    this.threads.set(key, { ...existing, updatedAt: now, lastHandledCreateTime })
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
    return listForApp(this.threads.values(), appId, (entry) => entry.updatedAt)
  }

  upsertPendingStatusCard(card: LarkPendingStatusCard): void {
    const key = pairKey(card.appId, card.messageId)
    this.pendingStatusCards.set(key, clonePendingStatusCard(card, true))
    capForApp(this.pendingStatusCards, card.appId, MAX_PENDING_CARDS_PER_APP, (e) => e.createdAt)
    this.schedulePersist()
  }

  hasPendingStatusCard(appId: string, messageId: string): boolean {
    return this.pendingStatusCards.has(pairKey(appId, messageId))
  }

  getPendingStatusCard(appId: string, messageId: string): LarkPendingStatusCard | undefined {
    const entry = this.pendingStatusCards.get(pairKey(appId, messageId))
    return entry ? clonePendingStatusCard(entry) : undefined
  }

  removePendingStatusCard(appId: string, messageId: string): boolean {
    const removed = this.pendingStatusCards.delete(pairKey(appId, messageId))
    if (removed) {
      this.schedulePersist()
    }
    return removed
  }

  listPendingStatusCards(appId: string, externalId?: string): LarkPendingStatusCard[] {
    return [...this.pendingStatusCards.values()]
      .filter((e) => e.appId === appId && (externalId === undefined || e.externalId === externalId))
      .map((e) => clonePendingStatusCard(e))
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  purgeApp(appId: string): void {
    const belongs = (entry: { appId: string }) => entry.appId === appId
    const removed =
      deleteMatching(this.threads, belongs) +
      deleteMatching(this.seenPeople, belongs) +
      deleteMatching(this.seenMessages, belongs) +
      deleteMatching(this.questionCards, belongs) +
      deleteMatching(this.pendingStatusCards, belongs)
    if (removed) {
      this.schedulePersist()
    }
  }

  async flush(options?: { throwOnError?: boolean }): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (options?.throwOnError && this.filePath !== ':memory:' && !this.loaded) {
      throw new Error('Lark state store is not loaded')
    }
    if (this.dirty && this.loaded) {
      this.enqueuePersist()
    }
    await this.flushChain
    if (options?.throwOnError && this.lastWriteError !== null) {
      throw this.lastWriteError
    }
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
        this.lastWriteError = null
      })
      .catch((error) => {
        this.dirty = true
        this.lastWriteError = error
        console.warn('[lark] Failed to persist state file:', error)
      })
  }

  private async writeSnapshot(): Promise<void> {
    await writeSnapshotFile(
      this.filePath,
      serializeSnapshot({
        threads: this.threads.values(),
        seenPeople: this.seenPeople.values(),
        seenMessages: this.seenMessages.values(),
        questionCards: [...this.questionCards.values()],
        pendingStatusCards: [...this.pendingStatusCards.values()]
      })
    )
  }
}
