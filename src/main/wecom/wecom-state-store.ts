// Local JSON state for WeCom: seen message ids, seen people, and where each conversation is.
import {
  parseWeComState,
  readWeComStateFile,
  serializeWeComState,
  WECOM_STATE_VERSION,
  writeWeComStateFile,
  type WeComPlaceRecord,
  type WeComSeenMessage,
  type WeComSeenPerson
} from './wecom-state-codec'

export const WECOM_SEEN_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const PRUNE_EVERY_INSERTS = 100
const MAX_SEEN_MESSAGES = 50_000
const MAX_SEEN_PEOPLE_PER_BOT = 2_000
const MAX_PLACES_PER_BOT = 1_000
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

const key = (wecomBotId: string, id: string): string => `${wecomBotId}\0${id}`

/** Keeps a bot's newest `limit` entries, judged by `at`. */
function capPerBot<T extends { wecomBotId: string }>(
  map: Map<string, T>,
  wecomBotId: string,
  limit: number,
  at: (entry: T) => number
): void {
  const own = [...map].filter(([, entry]) => entry.wecomBotId === wecomBotId)
  if (own.length <= limit) {
    return
  }
  own.sort((a, b) => at(a[1]) - at(b[1]))
  for (const [mapKey] of own.slice(0, own.length - limit)) {
    map.delete(mapKey)
  }
}

function dropBot<T extends { wecomBotId: string }>(
  map: Map<string, T>,
  wecomBotId: string
): boolean {
  let removed = false
  for (const [mapKey, entry] of map) {
    if (entry.wecomBotId === wecomBotId) {
      map.delete(mapKey)
      removed = true
    }
  }
  return removed
}

export class WeComStateStore {
  private readonly filePath: string
  private readonly seenMessages = new Map<string, WeComSeenMessage>()
  private readonly seenPeople = new Map<string, WeComSeenPerson>()
  private readonly places = new Map<string, WeComPlaceRecord>()
  private insertsSincePrune = 0
  private dirty = false
  private closed = false
  // Nothing is written until a load succeeds, so an unreadable file is never overwritten.
  private loaded = false
  private loadFailure: string | null = null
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
    const file = await readWeComStateFile(this.filePath)
    if (file.status === 'error') {
      this.loadFailure = 'unreadable'
      console.warn('[wecom] state file could not be read; persistence stays disabled')
      return
    }
    if (file.status === 'ok') {
      const snapshot = parseWeComState(file.raw)
      if (snapshot === 'corrupt' || snapshot === 'newer') {
        // Writing a partial in-memory state over the saved one would lose dedupe records.
        this.loadFailure = snapshot
        console.warn('[wecom] state snapshot was not readable; persistence stays disabled')
        return
      }
      snapshot.seenMessages.forEach((m) => this.seenMessages.set(key(m.wecomBotId, m.msgId), m))
      snapshot.seenPeople.forEach((p) => this.seenPeople.set(key(p.wecomBotId, p.userId), p))
      snapshot.places.forEach((p) => this.places.set(key(p.wecomBotId, p.externalId), p))
    }
    this.loaded = true
    if (this.dirty) {
      this.schedulePersist()
    }
  }

  /** Why persistence is off, if the snapshot could not be read. */
  get failure(): string | null {
    return this.loadFailure
  }

  /** True the first time this bot sees `msgId`; false for a repeat inside the 7-day window. */
  markMessageSeen(wecomBotId: string, msgId: string, now = Date.now()): boolean {
    const mapKey = key(wecomBotId, msgId)
    if (this.seenMessages.has(mapKey)) {
      return false
    }
    this.seenMessages.set(mapKey, { wecomBotId, msgId, seenAt: now })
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

  pruneSeenMessages(now = Date.now()): number {
    const cutoff = now - WECOM_SEEN_MESSAGE_TTL_MS
    let removed = 0
    for (const [mapKey, entry] of this.seenMessages) {
      if (entry.seenAt < cutoff) {
        this.seenMessages.delete(mapKey)
        removed += 1
      }
    }
    if (removed > 0) {
      this.schedulePersist()
    }
    return removed
  }

  getLastInboundMessageAt(wecomBotId: string): number | undefined {
    let latest: number | undefined
    for (const entry of this.seenMessages.values()) {
      if (entry.wecomBotId === wecomBotId && (latest === undefined || entry.seenAt > latest)) {
        latest = entry.seenAt
      }
    }
    return latest
  }

  recordSeenPerson(wecomBotId: string, userId: string, now = Date.now()): void {
    this.seenPeople.set(key(wecomBotId, userId), { wecomBotId, userId, lastSeenAt: now })
    capPerBot(this.seenPeople, wecomBotId, MAX_SEEN_PEOPLE_PER_BOT, (person) => person.lastSeenAt)
    this.schedulePersist()
  }

  hasSeenPerson(wecomBotId: string, userId: string): boolean {
    return this.seenPeople.has(key(wecomBotId, userId))
  }

  listSeenPeople(wecomBotId: string): WeComSeenPerson[] {
    return [...this.seenPeople.values()]
      .filter((person) => person.wecomBotId === wecomBotId)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
  }

  recordPlace(
    wecomBotId: string,
    externalId: string,
    chatType: 'single' | 'group',
    target: string,
    now = Date.now()
  ): void {
    const mapKey = key(wecomBotId, externalId)
    this.places.set(mapKey, { wecomBotId, externalId, chatType, target, updatedAt: now })
    capPerBot(this.places, wecomBotId, MAX_PLACES_PER_BOT, (place) => place.updatedAt)
    this.schedulePersist()
  }

  findPlace(wecomBotId: string, externalId: string): WeComPlaceRecord | null {
    return this.places.get(key(wecomBotId, externalId)) ?? null
  }

  purgeBot(wecomBotId: string): void {
    const maps: Map<string, { wecomBotId: string }>[] = [
      this.seenMessages,
      this.seenPeople,
      this.places
    ]
    if (maps.map((map) => dropBot(map, wecomBotId)).some(Boolean)) {
      this.schedulePersist()
    }
  }

  async flush(options?: { throwOnError?: boolean }): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (options?.throwOnError && this.filePath !== ':memory:' && !this.loaded) {
      throw new Error('WeCom state store is not loaded')
    }
    if (this.dirty && this.loaded) {
      this.enqueuePersist()
    }
    await this.flushChain
    if (options?.throwOnError && this.lastWriteError !== null) {
      throw this.lastWriteError
    }
  }

  /** Writes what the debounce still holds, then stops persisting. Callers await this before exit. */
  async close(): Promise<void> {
    await this.flush()
    this.closed = true
  }

  // Debounced: a busy bot delivers every message, and each one would rewrite the file.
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
        await writeWeComStateFile(
          this.filePath,
          serializeWeComState({
            version: WECOM_STATE_VERSION,
            seenMessages: [...this.seenMessages.values()],
            seenPeople: [...this.seenPeople.values()],
            places: [...this.places.values()]
          })
        )
        this.lastWriteError = null
      })
      .catch((error: unknown) => {
        this.dirty = true
        this.lastWriteError = error
        console.warn(
          '[wecom] failed to persist state file:',
          error instanceof Error ? error.name : ''
        )
      })
  }
}
