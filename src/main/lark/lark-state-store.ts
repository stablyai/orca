// Local async JSON state for Feishu/Lark: active threads, seen people, and 7-day message_id dedup.
import {
  capForApp,
  clonePendingStatusCard,
  deleteForApp,
  listForApp,
  pairKey,
  readSnapshotFile,
  serializeSnapshot,
  writeSnapshotFile,
  type LarkPendingReview,
  type LarkPendingStatusCard,
  type LarkSeenPerson,
  type LarkThreadRecord
} from './lark-state-codec'
import {
  LARK_SEEN_MESSAGE_TTL_MS,
  listLarkSeenPeople,
  latestLarkInboundAt,
  markLarkMessageSeen,
  pruneLarkSeenMessages,
  recordLarkSeenPerson,
  type LarkSeenMessage
} from './lark-state-seen'

export type { LarkPendingReview, LarkPendingStatusCard, LarkSeenPerson, LarkThreadRecord }

export { LARK_SEEN_MESSAGE_TTL_MS }

const MAX_THREADS_PER_APP = 1_000
const MAX_PENDING_CARDS_PER_APP = 500
const MAX_REVIEWS_PER_APP = 50
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

export class LarkStateStore {
  private readonly filePath: string
  private readonly threads = new Map<string, LarkThreadRecord>()
  private readonly seenPeople = new Map<string, LarkSeenPerson>()
  private readonly seenMessages = new Map<string, LarkSeenMessage>()
  private readonly pendingStatusCards = new Map<string, LarkPendingStatusCard>()
  private readonly reviews = new Map<string, LarkPendingReview>()
  private readonly seenInsertState = { insertsSincePrune: 0 }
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
      const {
        threads,
        seenPeople,
        seenMessages,
        pendingStatusCards = [],
        reviews = []
      } = res.snapshot
      threads.forEach((t) => this.threads.set(pairKey(t.appId, t.threadId), t))
      seenPeople.forEach((p) => this.seenPeople.set(pairKey(p.appId, p.openId), p))
      seenMessages.forEach((m) => this.seenMessages.set(pairKey(m.appId, m.messageId), m))
      pendingStatusCards.forEach((c) =>
        this.pendingStatusCards.set(pairKey(c.appId, c.messageId), clonePendingStatusCard(c))
      )
      reviews.forEach((r) => this.reviews.set(pairKey(r.appId, r.messageId), { ...r }))
    }
    this.loaded = true
  }

  markMessageSeen(appId: string, messageId: string, now: number = Date.now()): boolean {
    return markLarkMessageSeen(
      this.seenMessages,
      this.seenInsertState,
      appId,
      messageId,
      now,
      () => this.schedulePersist(),
      (time) => this.pruneSeenMessages(time)
    )
  }

  getLastInboundMessageAt(appId: string): number | undefined {
    return latestLarkInboundAt(this.seenMessages.values(), appId)
  }

  pruneSeenMessages(now: number = Date.now()): number {
    return pruneLarkSeenMessages(this.seenMessages, now, () => this.schedulePersist())
  }

  recordSeenPerson(appId: string, openId: string, name = '', now = Date.now()): void {
    recordLarkSeenPerson(this.seenPeople, appId, openId, name, now, () => this.schedulePersist())
  }

  listSeenPeople(appId: string): LarkSeenPerson[] {
    return listLarkSeenPeople(this.seenPeople.values(), appId)
  }

  upsertThread(input: {
    appId: string
    threadId: string
    rootMessageId: string
    chatId: string
    botId: string
    now?: number
  }): void {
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

  upsertReview(review: LarkPendingReview): void {
    this.reviews.set(pairKey(review.appId, review.messageId), { ...review })
    capForApp(this.reviews, review.appId, MAX_REVIEWS_PER_APP, (entry) => entry.createdAt)
    this.schedulePersist()
  }

  listReviews(appId: string): LarkPendingReview[] {
    return [...this.reviews.values()]
      .filter((entry) => entry.appId === appId)
      .map((entry) => ({ ...entry }))
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  removeReview(appId: string, messageId: string): boolean {
    const removed = this.reviews.delete(pairKey(appId, messageId))
    if (removed) {
      this.schedulePersist()
    }
    return removed
  }

  purgeApp(appId: string): void {
    if (
      [this.threads, this.seenPeople, this.seenMessages, this.pendingStatusCards, this.reviews]
        .map((m) => deleteForApp(m, appId))
        .some(Boolean)
    ) {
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
        pendingStatusCards: [...this.pendingStatusCards.values()],
        reviews: [...this.reviews.values()]
      })
    )
  }
}
