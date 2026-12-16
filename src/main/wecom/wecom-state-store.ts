// Local state for WeCom: which callbacks were already answered, and how to answer the ones owed.
// A callback's `req_id` is the only way the platform accepts a reply, so it is bound to the exact
// message and conversation that asked, persisted, and dropped the moment that binding can go stale.
import { trackWeComState } from './wecom-shutdown'
import { join } from 'node:path'
import { connectorStateFolder } from '../bots/profile-state-root'
import {
  pairKey,
  readSnapshotFile,
  writeSnapshotFile,
  type WeComReplyBinding,
  type WeComSeenMessage
} from './wecom-state-codec'

export type { WeComReplyBinding } from './wecom-state-codec'

/** The platform re-pushes a callback it did not see answered; a week of ids is plenty. */
export const WECOM_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
/** Replies are accepted for 24 hours after the callback that asked. */
export const WECOM_REPLY_BINDING_TTL_MS = 24 * 60 * 60 * 1_000
const MAX_SEEN_MESSAGES = 50_000
const MAX_REPLY_BINDINGS = 5_000
const PRUNE_EVERY_INSERTS = 100
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

// Closing stores retain ownership until their last write has reached disk.
const closing = new Map<string, WeComStateStore>()

export class WeComStateStore {
  private readonly filePath: string
  private readonly persistDebounceMs: number
  private readonly seenMessages = new Map<string, WeComSeenMessage>()
  private readonly replyBindings = new Map<string, WeComReplyBinding>()
  private insertsSincePrune = 0
  private untrack?: () => void
  private dirty = false
  private closed = false
  /** Nothing is written until a load succeeds, so an unreadable file is never overwritten. */
  private loaded = false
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
      return
    }
    const previous = closing.get(this.filePath)
    if (previous) {
      await previous.close()
      if (closing.has(this.filePath)) {
        throw new Error('wecom_state_flush_failed')
      }
    }
    const snapshot = await readSnapshotFile(this.filePath)
    if (snapshot === 'unreadable') {
      return
    }
    if (typeof snapshot !== 'string') {
      for (const entry of snapshot.seenMessages) {
        this.seenMessages.set(pairKey(entry.wecomBotId, entry.msgid), entry)
      }
      for (const entry of snapshot.replyBindings) {
        this.replyBindings.set(pairKey(entry.externalId, entry.deliveryId), entry)
      }
    }
    if (this.closed) {
      return
    }
    this.loaded = true
    this.untrack = trackWeComState(() => this.close())
    if (this.dirty) {
      this.schedulePersist()
    }
  }

  close(): Promise<void> {
    if (!this.loaded) {
      this.closed = true
      return this.flushChain
    }
    closing.set(this.filePath, this)
    this.closed = true
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (this.dirty) {
      this.queuePersist()
    }
    return this.flushChain.then(() => {
      if (!this.dirty && closing.get(this.filePath) === this) {
        closing.delete(this.filePath)
        this.untrack?.()
        this.loaded = false
      }
    })
  }

  /** Whether this callback was already answered, within the TTL: read-only, so handling can decide. */
  hasSeenMessage(wecomBotId: string, msgid: string, now: number = Date.now()): boolean {
    const existing = this.seenMessages.get(pairKey(wecomBotId, msgid))
    return existing !== undefined && existing.seenAt >= now - WECOM_SEEN_MESSAGE_TTL_MS
  }

  /** First sight of a callback: false for a duplicate the platform re-pushed within the TTL. */
  markMessageSeen(wecomBotId: string, msgid: string, now: number = Date.now()): boolean {
    const cutoff = now - WECOM_SEEN_MESSAGE_TTL_MS
    const key = pairKey(wecomBotId, msgid)
    const existing = this.seenMessages.get(key)
    if (existing && existing.seenAt >= cutoff) {
      return false
    }
    this.seenMessages.delete(key)
    this.seenMessages.set(key, { wecomBotId, msgid, seenAt: now })
    for (const oldest of this.seenMessages.keys()) {
      if (this.seenMessages.size <= MAX_SEEN_MESSAGES) {
        break
      }
      this.seenMessages.delete(oldest)
    }
    this.insertsSincePrune += 1
    this.markDirty()
    if (this.insertsSincePrune >= PRUNE_EVERY_INSERTS) {
      this.insertsSincePrune = 0
      this.pruneSeenMessages(now)
    }
    return true
  }

  rememberReplyBinding(binding: WeComReplyBinding): void {
    this.replyBindings.set(pairKey(binding.externalId, binding.deliveryId), binding)
    const cutoff = binding.createdAt - WECOM_REPLY_BINDING_TTL_MS
    for (const [candidateKey, candidate] of this.replyBindings) {
      if (candidate.createdAt < cutoff) {
        this.replyBindings.delete(candidateKey)
      }
    }
    for (const oldest of this.replyBindings.keys()) {
      if (this.replyBindings.size <= MAX_REPLY_BINDINGS) {
        break
      }
      this.replyBindings.delete(oldest)
    }
    this.markDirty()
  }

  getReplyBinding(externalId: string, deliveryId: string): WeComReplyBinding | null {
    return this.replyBindings.get(pairKey(externalId, deliveryId)) ?? null
  }

  updateReplyBinding(
    externalId: string,
    deliveryId: string,
    patch: Partial<
      Pick<
        WeComReplyBinding,
        'acknowledged' | 'streamId' | 'streamStartedAt' | 'placeholderAccepted'
      >
    >
  ): void {
    const key = pairKey(externalId, deliveryId)
    const existing = this.replyBindings.get(key)
    if (existing) {
      this.replyBindings.set(key, { ...existing, ...patch })
      this.markDirty()
    }
  }

  forgetReplyBinding(externalId: string, deliveryId: string): void {
    if (this.replyBindings.delete(pairKey(externalId, deliveryId))) {
      this.markDirty()
    }
  }

  /** Drops everything a bot taught this host: its dedupe trail and any owed reply pointing at it. */
  purgeBot(wecomBotId: string): void {
    let changed = false
    for (const [key, entry] of this.seenMessages) {
      if (entry.wecomBotId === wecomBotId) {
        this.seenMessages.delete(key)
        changed = true
      }
    }
    for (const [key, entry] of this.replyBindings) {
      if (entry.wecomBotId === wecomBotId) {
        this.replyBindings.delete(key)
        changed = true
      }
    }
    if (changed) {
      this.markDirty()
    }
  }

  /** Replies still owed to one bot's callbacks: dropped when that connection can no longer answer. */
  clearReplyBindings(wecomBotId: string): void {
    let changed = false
    for (const [key, entry] of this.replyBindings) {
      if (entry.wecomBotId === wecomBotId) {
        this.replyBindings.delete(key)
        changed = true
      }
    }
    if (changed) {
      this.markDirty()
    }
  }

  pruneSeenMessages(now: number = Date.now()): number {
    const cutoff = now - WECOM_SEEN_MESSAGE_TTL_MS
    let removed = 0
    for (const [key, entry] of this.seenMessages) {
      if (entry.seenAt < cutoff) {
        this.seenMessages.delete(key)
        removed += 1
      }
    }
    const bindingCutoff = now - WECOM_REPLY_BINDING_TTL_MS
    for (const [key, entry] of this.replyBindings) {
      if (entry.createdAt < bindingCutoff) {
        this.replyBindings.delete(key)
        removed += 1
      }
    }
    if (removed > 0) {
      this.markDirty()
    }
    return removed
  }

  private markDirty(): void {
    this.dirty = true
    this.schedulePersist()
  }

  private schedulePersist(): void {
    if (this.filePath === ':memory:' || !this.loaded || this.closed || this.persistTimer) {
      return
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.queuePersist()
    }, this.persistDebounceMs)
    this.persistTimer.unref?.()
  }

  private queuePersist(): void {
    if (this.filePath === ':memory:' || !this.loaded || !this.dirty) {
      return
    }
    this.dirty = false
    const payload = JSON.stringify({
      version: 1,
      seenMessages: [...this.seenMessages.values()],
      replyBindings: [...this.replyBindings.values()]
    })
    this.flushChain = this.flushChain
      .then(() => writeSnapshotFile(this.filePath, payload))
      .catch((error: unknown) => {
        this.dirty = true
        console.warn('[wecom] could not save state', error)
      })
  }
}

/** Beside the credentials, so a shared profile folder keeps both: a binding without its bot is useless. */
export function defaultWeComStateStorePath(userDataPath: string): string {
  return join(connectorStateFolder('wecom', userDataPath), 'state.json')
}
