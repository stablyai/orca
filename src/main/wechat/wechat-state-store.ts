// Plain-JSON state for local WeChat iLink bots: the getupdates cursor, seen message ids and
// per-conversation context tokens (iLink issues one per inbound message; replies echo it).
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/profile-state-root'

const BotStateSchema = lazyZodSchema(() =>
  z.object({
    getUpdatesBuf: z.string().default(''),
    seenMessageIds: z.array(z.string()).max(500).default([]),
    contextTokens: z.record(z.string().min(1), z.string().min(1)).default({}),
    messageContextTokens: z.record(z.string().min(1), z.string().min(1)).default({})
  })
)
const PersistedStateSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    bots: z.record(z.string().min(1), BotStateSchema).default({})
  })
)

export type WechatBotState = z.infer<typeof BotStateSchema>

export function defaultWechatStatePath(userDataPath?: string): string {
  return join(connectorStateFolder('wechat', userDataPath), 'state.json')
}

const EMPTY_BOT_STATE: WechatBotState = {
  getUpdatesBuf: '',
  seenMessageIds: [],
  contextTokens: {},
  messageContextTokens: {}
}

export class WechatStateStore {
  private readonly filePath: string
  private state: z.infer<typeof PersistedStateSchema> = { version: 1, bots: {} }
  private loaded: Promise<void> | null = null
  private persist: Promise<void> = Promise.resolve()
  private closed = false
  private lastPersistError: unknown = null
  /** The newest persist chain per state file. A replacement store on the same path awaits it in
   *  load(), so a disable/re-enable never reads a cursor the outgoing store has not written yet. */
  private static readonly drains = new Map<string, Promise<void>>()

  constructor(filePath: string = defaultWechatStatePath()) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  load(): Promise<void> {
    this.loaded ??= (async () => {
      const previous = WechatStateStore.drains.get(this.filePath)
      if (previous) {
        await previous
      }
      await this.loadFromDisk()
    })().catch((error: unknown) => {
      this.loaded = null
      throw error
    })
    return this.loaded
  }

  private async loadFromDisk(): Promise<void> {
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf-8')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
      this.state = { version: 1, bots: {} }
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      this.state = { version: 1, bots: {} }
      return
    }
    const result = PersistedStateSchema.safeParse(parsed)
    this.state = result.success ? result.data : { version: 1, bots: {} }
  }

  private botState(wechatBotId: string): WechatBotState {
    return this.state.bots[wechatBotId] ?? { ...EMPTY_BOT_STATE }
  }

  getUpdatesBuf(wechatBotId: string): string {
    return this.botState(wechatBotId).getUpdatesBuf
  }

  contextToken(wechatBotId: string, userId: string): string | undefined {
    return this.botState(wechatBotId).contextTokens[userId]
  }

  /** The token of one inbound message, kept so a reply answers the message it came from. */
  messageContextToken(wechatBotId: string, messageId: string): string | undefined {
    return this.botState(wechatBotId).messageContextTokens[messageId]
  }

  isSeen(wechatBotId: string, messageId: string): boolean {
    return this.botState(wechatBotId).seenMessageIds.includes(messageId)
  }

  setGetUpdatesBuf(wechatBotId: string, buf: string): void {
    this.ensure(wechatBotId).getUpdatesBuf = buf
    this.schedulePersist()
  }

  setContextToken(wechatBotId: string, userId: string, token: string): void {
    this.ensure(wechatBotId).contextTokens[userId] = token
    this.schedulePersist()
  }

  /** Stores one message's token, keeping only the newest `limit`, like seen ids. */
  setMessageContextToken(wechatBotId: string, messageId: string, token: string, limit = 500): void {
    const entry = this.ensure(wechatBotId)
    entry.messageContextTokens[messageId] = token
    const ids = Object.keys(entry.messageContextTokens)
    if (ids.length > limit) {
      for (const id of ids.slice(0, ids.length - limit)) {
        delete entry.messageContextTokens[id]
      }
    }
    this.schedulePersist()
  }

  /** Marks a message seen, keeping only the newest `limit` ids. */
  markSeen(wechatBotId: string, messageId: string, limit = 500): void {
    const entry = this.ensure(wechatBotId)
    if (!entry.seenMessageIds.includes(messageId)) {
      entry.seenMessageIds.push(messageId)
      if (entry.seenMessageIds.length > limit) {
        entry.seenMessageIds = entry.seenMessageIds.slice(-limit)
      }
      this.schedulePersist()
    }
  }

  purgeBot(wechatBotId: string): void {
    if (wechatBotId in this.state.bots) {
      delete this.state.bots[wechatBotId]
      this.schedulePersist()
    }
  }

  close(): void {
    // Stop new writes; the queued ones still drain so a replacement store on the same path is
    // never overwritten by this store's stale snapshot.
    this.closed = true
  }

  /** Resolves once every queued write has reached disk. A failed write is rescheduled, so a
   *  purge whose write failed stays retryable: memory no longer holds the account, but disk
   *  still does until the rescheduled write lands. */
  drained(): Promise<void> {
    return this.persist.then(() => {
      const error = this.lastPersistError
      this.lastPersistError = null
      if (error) {
        this.schedulePersist()
        throw error
      }
    })
  }

  private ensure(wechatBotId: string): WechatBotState {
    let entry = this.state.bots[wechatBotId]
    if (!entry) {
      entry = {
        ...EMPTY_BOT_STATE,
        seenMessageIds: [],
        contextTokens: {},
        messageContextTokens: {}
      }
      this.state.bots[wechatBotId] = entry
    }
    return entry
  }

  private schedulePersist(): void {
    if (this.closed) {
      return
    }
    const snapshot = JSON.stringify(this.state)
    this.persist = this.persist.then(async () => {
      try {
        const dir = dirname(this.filePath)
        await mkdir(dir, { recursive: true })
        const tmp = `${this.filePath}.${process.pid}.tmp`
        await writeFile(tmp, snapshot, 'utf-8')
        await rename(tmp, this.filePath)
      } catch (error) {
        // A failed write must not poison the queue: the next write of the latest state still runs.
        console.warn('[wechat] state persist failed', error)
        this.lastPersistError = error
      }
    })
    WechatStateStore.drains.set(this.filePath, this.persist)
  }
}
