// Local async JSON state for DingTalk: msgId dedup (7 days), seen people, chat targets, live cards, sent parts.
import { readFile, rename } from 'node:fs/promises'
import {
  capForClient,
  deleteForClient,
  Snapshot,
  type DingTalkChatRecord,
  type DingTalkPendingCard,
  type DingTalkSeenMessage,
  type DingTalkSeenPerson,
  type SentPartsRecord
} from './dingtalk-state-codec'
export type {
  DingTalkChatRecord,
  DingTalkPendingCard,
  DingTalkSeenPerson
} from './dingtalk-state-codec'
import { isEnoent, pairKey, writeSnapshotFile } from '../lark/lark-state-codec'

export const DINGTALK_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const MAX_SEEN_MESSAGES = 50_000
const SENT_PARTS_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

export class DingTalkStateStore {
  private readonly filePath: string
  private readonly seenMessages = new Map<string, DingTalkSeenMessage>()
  private readonly seenPeople = new Map<string, DingTalkSeenPerson>()
  private readonly chats = new Map<string, DingTalkChatRecord>()
  private readonly pendingCards = new Map<string, DingTalkPendingCard>()
  private readonly sentParts = new Map<string, SentPartsRecord>()
  private readonly persistDebounceMs: number
  // Nothing is written until a load succeeds, so an unreadable file is never overwritten.
  private loaded = false
  private dirty = false
  private closed = false
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private flushChain: Promise<void> = Promise.resolve()

  constructor(filePath: string = ':memory:', options?: { persistDebounceMs?: number }) {
    this.filePath = filePath
    this.persistDebounceMs = options?.persistDebounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS
  }

  get path(): string {
    return this.filePath
  }

  async load(): Promise<void> {
    if (this.filePath === ':memory:') {
      this.loaded = true
      return
    }
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if (isEnoent(error)) {
        this.loaded = true
      } else {
        console.warn('[dingtalk] Failed to read state file; keeping it untouched')
      }
      return
    }
    let json: unknown = null
    try {
      json = JSON.parse(raw)
    } catch {}
    const parsed = Snapshot.safeParse(json)
    if (!parsed.success) {
      // Move an unreadable or newer file aside; if that fails, never persist over it.
      const version =
        typeof json === 'object' && json !== null && 'version' in json ? json.version : 0
      const suffix = typeof version === 'number' && version > 1 ? 'newer' : 'corrupt'
      try {
        await rename(this.filePath, `${this.filePath}.${suffix}.bak`)
        this.loaded = true
      } catch {
        console.warn('[dingtalk] Unreadable state file could not be moved aside; not persisting')
      }
      return
    }
    for (const m of parsed.data.seenMessages) {
      this.seenMessages.set(pairKey(m.clientId, m.msgId), m)
    }
    for (const p of parsed.data.seenPeople) {
      this.seenPeople.set(pairKey(p.clientId, p.staffId), p)
    }
    for (const c of parsed.data.chats) {
      this.chats.set(pairKey(c.clientId, c.externalId), c)
    }
    for (const c of parsed.data.pendingCards) {
      this.pendingCards.set(pairKey(c.clientId, c.outTrackId), c)
    }
    for (const s of parsed.data.sentParts) {
      this.sentParts.set(pairKey(s.clientId, s.answerDeliveryId), s)
    }
    this.loaded = true
    if (this.dirty) {
      this.schedulePersist()
    }
  }

  /** True on first sight of `(clientId, msgId)`; false for a redelivery within the TTL. */
  markMessageSeen(clientId: string, msgId: string, now: number): boolean {
    const key = pairKey(clientId, msgId)
    const existing = this.seenMessages.get(key)
    if (existing && existing.seenAt >= now - DINGTALK_SEEN_MESSAGE_TTL_MS) {
      return false
    }
    this.seenMessages.delete(key)
    this.seenMessages.set(key, { clientId, msgId, seenAt: now })
    for (const [oldKey, entry] of this.seenMessages) {
      if (
        this.seenMessages.size <= MAX_SEEN_MESSAGES &&
        entry.seenAt >= now - DINGTALK_SEEN_MESSAGE_TTL_MS
      ) {
        break
      }
      this.seenMessages.delete(oldKey)
    }
    this.schedulePersist()
    return true
  }

  getLastInboundMessageAt(clientId: string): number | undefined {
    let latest: number | undefined
    for (const entry of this.seenMessages.values()) {
      if (entry.clientId === clientId && (latest === undefined || entry.seenAt > latest)) {
        latest = entry.seenAt
      }
    }
    return latest
  }

  recordSeenPerson(clientId: string, staffId: string, nick: string, now: number): void {
    const key = pairKey(clientId, staffId)
    const existing = this.seenPeople.get(key)
    if (existing && existing.nick === nick && now - existing.lastSeenAt < 60_000) {
      return
    }
    this.seenPeople.set(key, {
      clientId,
      staffId,
      nick: nick || existing?.nick || '',
      lastSeenAt: now
    })
    capForClient(this.seenPeople, clientId, (p) => p.lastSeenAt)
    this.schedulePersist()
  }

  listSeenPeople(clientId: string): DingTalkSeenPerson[] {
    return [...this.seenPeople.values()]
      .filter((p) => p.clientId === clientId)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
  }

  upsertChat(chat: DingTalkChatRecord): void {
    this.chats.set(pairKey(chat.clientId, chat.externalId), chat)
    capForClient(this.chats, chat.clientId, (c) => c.updatedAt)
    this.schedulePersist()
  }

  getChat(clientId: string, externalId: string): DingTalkChatRecord | undefined {
    return this.chats.get(pairKey(clientId, externalId))
  }

  upsertPendingCard(card: DingTalkPendingCard): void {
    this.pendingCards.set(pairKey(card.clientId, card.outTrackId), {
      ...card,
      deliveryIds: [...card.deliveryIds]
    })
    capForClient(this.pendingCards, card.clientId, (c) => c.createdAt)
    this.schedulePersist()
  }

  getPendingCard(clientId: string, outTrackId: string): DingTalkPendingCard | undefined {
    return this.pendingCards.get(pairKey(clientId, outTrackId))
  }

  listPendingCards(clientId: string, externalId?: string): DingTalkPendingCard[] {
    return [...this.pendingCards.values()].filter(
      (c) => c.clientId === clientId && (externalId === undefined || c.externalId === externalId)
    )
  }

  removePendingCard(clientId: string, outTrackId: string): void {
    if (this.pendingCards.delete(pairKey(clientId, outTrackId))) {
      this.schedulePersist()
    }
  }

  /** How many parts of an answer were already posted, so a retry resumes instead of repeating them. */
  getSentParts(clientId: string, answerDeliveryId: string): number {
    return this.sentParts.get(pairKey(clientId, answerDeliveryId))?.parts ?? 0
  }

  setSentParts(clientId: string, answerDeliveryId: string, parts: number, now: number): void {
    this.sentParts.set(pairKey(clientId, answerDeliveryId), {
      clientId,
      answerDeliveryId,
      parts,
      at: now
    })
    for (const [key, entry] of this.sentParts) {
      if (now - entry.at > SENT_PARTS_TTL_MS) {
        this.sentParts.delete(key)
      }
    }
    this.schedulePersist()
  }

  clearSentParts(clientId: string, answerDeliveryId: string): void {
    if (this.sentParts.delete(pairKey(clientId, answerDeliveryId))) {
      this.schedulePersist()
    }
  }

  purgeClient(clientId: string): void {
    const changed = [
      deleteForClient(this.seenMessages, clientId),
      deleteForClient(this.seenPeople, clientId),
      deleteForClient(this.chats, clientId),
      deleteForClient(this.pendingCards, clientId),
      deleteForClient(this.sentParts, clientId)
    ].some(Boolean)
    if (changed) {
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

  close(): void {
    void this.flush()
    this.closed = true
  }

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
        await writeSnapshotFile(
          this.filePath,
          JSON.stringify({
            version: 1,
            seenMessages: [...this.seenMessages.values()],
            seenPeople: [...this.seenPeople.values()],
            chats: [...this.chats.values()],
            pendingCards: [...this.pendingCards.values()],
            sentParts: [...this.sentParts.values()]
          })
        )
      })
      .catch(() => {
        console.warn('[dingtalk] Failed to persist state file')
      })
  }
}
