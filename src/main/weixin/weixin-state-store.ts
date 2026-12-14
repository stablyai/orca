// Atomic async state for Weixin accounts: message cursor, seen ids, owner candidate, reply bindings.
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/profile-state-root'

/** A claimed inbound message is remembered this long, so a replayed poll neither wakes nor replies twice. */
export const WEIXIN_SEEN_MESSAGE_TTL_MS = 24 * 60 * 60 * 1000
const MAX_SEEN_MESSAGES = 2_000
const MAX_BINDINGS = 200
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

const ReplyBindingSchema = lazyZodSchema(() =>
  z.object({
    externalId: z.string().min(1),
    userId: z.string().min(1),
    contextToken: z.string().min(1),
    boundAt: z.number(),
    messageId: z.number()
  })
)

const AccountStateSchema = lazyZodSchema(() =>
  z.object({
    cursor: z.string(),
    seenMessageIds: z.record(z.string(), z.number()),
    bindings: z.record(z.string(), ReplyBindingSchema),
    pendingOwner: z
      .object({ userId: z.string().min(1), at: z.number(), name: z.string().optional() })
      .optional(),
    sessionPausedUntil: z.number().optional()
  })
)

const PersistedStateSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), accounts: z.record(z.string(), AccountStateSchema) })
)

export type WeixinReplyBinding = z.infer<typeof ReplyBindingSchema>

export type WeixinPendingOwner = { userId: string; at: number; name?: string }

export type WeixinAccountState = {
  cursor: string
  seenMessageIds: Record<string, number>
  bindings: Record<string, WeixinReplyBinding>
  pendingOwner?: WeixinPendingOwner
  sessionPausedUntil?: number
}

type PersistedState = { version: 1; accounts: Record<string, WeixinAccountState> }

function emptyAccountState(): WeixinAccountState {
  return { cursor: '', seenMessageIds: {}, bindings: {} }
}

export function defaultWeixinStatePath(userDataPath?: string): string {
  return join(connectorStateFolder('weixin', userDataPath), 'state.json')
}

function pruneSeen(seen: Record<string, number>, now: number): Record<string, number> {
  const fresh = Object.entries(seen).filter(([, at]) => now - at < WEIXIN_SEEN_MESSAGE_TTL_MS)
  if (fresh.length <= MAX_SEEN_MESSAGES) {
    return Object.fromEntries(fresh)
  }
  fresh.sort((a, b) => b[1] - a[1])
  return Object.fromEntries(fresh.slice(0, MAX_SEEN_MESSAGES))
}

export class WeixinStateStore {
  private readonly filePath: string
  private readonly persistDebounceMs: number
  private state: PersistedState = { version: 1, accounts: {} }
  private loadPromise: Promise<void> | null = null
  private dirty = false
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(
    filePath: string = defaultWeixinStatePath(),
    options?: { persistDebounceMs?: number }
  ) {
    this.filePath = filePath
    this.persistDebounceMs = options?.persistDebounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS
  }

  get path(): string {
    return this.filePath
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
      raw = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
      this.state = { version: 1, accounts: {} }
      return
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch {
      parsedJson = null
    }
    const parsed = PersistedStateSchema.safeParse(parsedJson)
    if (parsed.success) {
      this.state = { version: 1, accounts: parsed.data.accounts }
      return
    }
    // Keep an unreadable or newer-version file instead of overwriting it.
    await rename(this.filePath, `${this.filePath}.unreadable.bak`).catch(() => undefined)
    this.state = { version: 1, accounts: {} }
  }

  private ensureAccount(ilinkBotId: string): WeixinAccountState {
    let entry = this.state.accounts[ilinkBotId]
    if (!entry) {
      entry = emptyAccountState()
      this.state.accounts[ilinkBotId] = entry
    }
    return entry
  }

  getCursor(ilinkBotId: string): string {
    return this.state.accounts[ilinkBotId]?.cursor ?? ''
  }

  async setCursor(ilinkBotId: string, cursor: string): Promise<void> {
    if (!cursor) {
      return
    }
    await this.load()
    const account = this.ensureAccount(ilinkBotId)
    if (account.cursor === cursor) {
      return
    }
    account.cursor = cursor
    this.schedulePersist()
  }

  /** True the first time this message is seen; a replayed poll returns false. */
  async claimMessage(ilinkBotId: string, dedupKey: string, now = Date.now()): Promise<boolean> {
    await this.load()
    const account = this.ensureAccount(ilinkBotId)
    account.seenMessageIds = pruneSeen(account.seenMessageIds, now)
    if (dedupKey in account.seenMessageIds) {
      return false
    }
    account.seenMessageIds[dedupKey] = now
    this.schedulePersist()
    return true
  }

  /** Forgets a claim so a message whose handling failed can be handled again. */
  async releaseMessage(ilinkBotId: string, dedupKey: string): Promise<void> {
    await this.load()
    const account = this.state.accounts[ilinkBotId]
    if (!account || !(dedupKey in account.seenMessageIds)) {
      return
    }
    delete account.seenMessageIds[dedupKey]
    this.schedulePersist()
  }

  async setPendingOwner(ilinkBotId: string, candidate: WeixinPendingOwner): Promise<void> {
    await this.load()
    const account = this.ensureAccount(ilinkBotId)
    account.pendingOwner = candidate
    this.schedulePersist()
  }

  getPendingOwner(ilinkBotId: string): WeixinPendingOwner | null {
    return this.state.accounts[ilinkBotId]?.pendingOwner ?? null
  }

  async clearPendingOwner(ilinkBotId: string): Promise<void> {
    await this.load()
    const account = this.state.accounts[ilinkBotId]
    if (!account?.pendingOwner) {
      return
    }
    delete account.pendingOwner
    this.schedulePersist()
  }

  async bindReply(ilinkBotId: string, binding: WeixinReplyBinding): Promise<void> {
    await this.load()
    const account = this.ensureAccount(ilinkBotId)
    account.bindings[binding.externalId] = binding
    const entries = Object.entries(account.bindings)
    if (entries.length > MAX_BINDINGS) {
      entries.sort((a, b) => b[1].boundAt - a[1].boundAt)
      account.bindings = Object.fromEntries(entries.slice(0, MAX_BINDINGS))
    }
    this.schedulePersist()
  }

  getReplyBinding(ilinkBotId: string, externalId: string): WeixinReplyBinding | null {
    return this.state.accounts[ilinkBotId]?.bindings[externalId] ?? null
  }

  async dropBindingsForUser(ilinkBotId: string, userId: string): Promise<void> {
    await this.load()
    const account = this.state.accounts[ilinkBotId]
    if (!account) {
      return
    }
    const kept = Object.entries(account.bindings).filter(([, b]) => b.userId !== userId)
    if (kept.length === Object.keys(account.bindings).length) {
      return
    }
    account.bindings = Object.fromEntries(kept)
    this.schedulePersist()
  }

  async markSessionPaused(ilinkBotId: string, until: number): Promise<void> {
    await this.load()
    this.ensureAccount(ilinkBotId).sessionPausedUntil = until
    this.schedulePersist()
  }

  getSessionPausedUntil(ilinkBotId: string): number | null {
    return this.state.accounts[ilinkBotId]?.sessionPausedUntil ?? null
  }

  async clearSessionPause(ilinkBotId: string): Promise<void> {
    await this.load()
    const account = this.state.accounts[ilinkBotId]
    if (!account?.sessionPausedUntil) {
      return
    }
    delete account.sessionPausedUntil
    this.schedulePersist()
  }

  /** Disconnecting an account drops its cursor, claims and bindings with it. */
  async purgeAccount(ilinkBotId: string): Promise<void> {
    await this.load()
    if (!(ilinkBotId in this.state.accounts)) {
      return
    }
    delete this.state.accounts[ilinkBotId]
    this.schedulePersist()
  }

  flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (!this.dirty) {
      return this.writeQueue
    }
    this.dirty = false
    return this.persist().catch((error: unknown) => {
      this.dirty = true
      throw error
    })
  }

  private schedulePersist(): void {
    this.dirty = true
    if (this.persistTimer) {
      return
    }
    if (this.persistDebounceMs <= 0) {
      void this.flush().catch(() => undefined)
      return
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      void this.flush().catch(() => undefined)
    }, this.persistDebounceMs)
    this.persistTimer.unref?.()
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.state)
    const run = async () => {
      const dir = dirname(this.filePath)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      try {
        await chmod(dir, 0o700)
      } catch {}
      const temp = `${this.filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
      try {
        const handle = await open(temp, 'wx', 0o600)
        try {
          await handle.writeFile(snapshot, 'utf8')
          await handle.chmod(0o600)
        } finally {
          await handle.close()
        }
        await rename(temp, this.filePath)
      } finally {
        await rm(temp, { force: true }).catch(() => undefined)
      }
    }
    this.writeQueue = this.writeQueue.then(run, run)
    return this.writeQueue
  }
}
