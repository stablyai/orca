// Atomic async JSON state store for local Telegram bots.
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { connectorStateFolder } from '../bots/profile-state-root'
import {
  claimSeenMessage,
  emptyTelegramBotState,
  parsePersistedTelegramState,
  TELEGRAM_SEEN_MESSAGE_TTL_MS,
  type PersistedTelegramState,
  type TelegramBotRuntimeState,
  type TelegramSeenPerson,
  type TelegramTrackedThread
} from './telegram-state-codec'

export { TELEGRAM_SEEN_MESSAGE_TTL_MS, type TelegramSeenPerson, type TelegramTrackedThread }

const MAX_THREADS_PER_BOT = 1_000
const MAX_MESSAGE_IDS_PER_THREAD = 200
const MAX_SEEN_PEOPLE_PER_BOT = 2_000
const MAX_GROUPS_PER_BOT = 256
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

export function defaultTelegramStatePath(userDataPath?: string): string {
  return join(connectorStateFolder('telegram', userDataPath), 'state.json')
}

export class TelegramStateStore {
  private readonly filePath: string
  private readonly persistDebounceMs: number
  private state: PersistedTelegramState = { version: 1, bots: {} }
  private loadPromise: Promise<void> | null = null
  private dirty = false
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(
    filePath: string = defaultTelegramStatePath(),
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
      // A failed load is retried on the next call; nothing is written until one succeeds.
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
      this.state = { version: 1, bots: {} }
      return
    }
    const parsed = parsePersistedTelegramState(raw)
    if (parsed.ok) {
      this.state = parsed.state
      return
    }
    // Preserve unreadable or newer-version state files instead of overwriting them.
    const backupPath = `${this.filePath}.${parsed.reason}.bak`
    await rename(this.filePath, backupPath)
    this.state = { version: 1, bots: {} }
  }

  private ensureBot(telegramBotId: string): TelegramBotRuntimeState {
    let entry = this.state.bots[telegramBotId]
    if (!entry) {
      entry = emptyTelegramBotState()
      this.state.bots[telegramBotId] = entry
    }
    return entry
  }

  getOffset(telegramBotId: string): number {
    return this.state.bots[telegramBotId]?.updateOffset ?? 0
  }

  async setOffset(telegramBotId: string, nextOffset: number): Promise<void> {
    await this.load()
    const bot = this.ensureBot(telegramBotId)
    if (nextOffset <= bot.updateOffset) {
      return
    }
    bot.updateOffset = nextOffset
    this.schedulePersist()
  }

  private readonly seenMessageInsertsByBot = new Map<string, number>()

  async claimMessage(telegramBotId: string, dedupKey: string, now = Date.now()): Promise<boolean> {
    await this.load()
    const bot = this.ensureBot(telegramBotId)
    const count = this.seenMessageInsertsByBot.get(telegramBotId) ?? 0
    const { claimed, insertsSincePrune } = claimSeenMessage(bot.seenMessages, dedupKey, now, count)
    this.seenMessageInsertsByBot.set(telegramBotId, insertsSincePrune)
    if (claimed) {
      this.schedulePersist()
    }
    return claimed
  }

  /** Forgets claims so an update whose handling failed can be handled again. */
  async releaseMessages(telegramBotId: string, dedupKeys: readonly string[]): Promise<void> {
    await this.load()
    dedupKeys.forEach((key) => delete this.state.bots[telegramBotId]?.seenMessages[key])
    this.schedulePersist()
  }

  async recordPerson(
    telegramBotId: string,
    person: Omit<TelegramSeenPerson, 'lastSeenAt'>,
    now = Date.now()
  ): Promise<void> {
    await this.load()
    const bot = this.ensureBot(telegramBotId)
    const isNewPerson = !(person.userId in bot.seenPeople)
    bot.seenPeople[person.userId] = { ...person, lastSeenAt: now }
    if (isNewPerson && Object.keys(bot.seenPeople).length > MAX_SEEN_PEOPLE_PER_BOT) {
      const entries = Object.entries(bot.seenPeople)
      entries.sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt)
      bot.seenPeople = Object.fromEntries(entries.slice(0, MAX_SEEN_PEOPLE_PER_BOT))
    }
    this.schedulePersist()
  }

  listPeople(telegramBotId: string): TelegramSeenPerson[] {
    const bot = this.state.bots[telegramBotId]
    return bot ? Object.values(bot.seenPeople).sort((a, b) => b.lastSeenAt - a.lastSeenAt) : []
  }

  async recordGroupChat(telegramBotId: string, chatId: number): Promise<void> {
    await this.load()
    const bot = this.ensureBot(telegramBotId)
    if (bot.knownGroupChatIds.includes(chatId)) {
      return
    }
    bot.knownGroupChatIds = [chatId, ...bot.knownGroupChatIds].slice(0, MAX_GROUPS_PER_BOT)
    this.schedulePersist()
  }

  listGroupChats(telegramBotId: string): number[] {
    return [...(this.state.bots[telegramBotId]?.knownGroupChatIds ?? [])]
  }

  async bindThread(telegramBotId: string, thread: TelegramTrackedThread): Promise<void> {
    await this.load()
    const bot = this.ensureBot(telegramBotId)
    const existing = bot.threads[thread.conversationId]
    const mergedIds = existing
      ? [...new Set([...existing.messageIds, ...thread.messageIds])].slice(
          -MAX_MESSAGE_IDS_PER_THREAD
        )
      : thread.messageIds.slice(-MAX_MESSAGE_IDS_PER_THREAD)
    bot.threads[thread.conversationId] = { ...thread, messageIds: mergedIds }
    const entries = Object.entries(bot.threads)
    if (entries.length > MAX_THREADS_PER_BOT) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      bot.threads = Object.fromEntries(entries.slice(0, MAX_THREADS_PER_BOT))
    }
    this.schedulePersist()
  }

  async addMessageToThread(
    telegramBotId: string,
    conversationId: string,
    messageId: number,
    now = Date.now()
  ): Promise<void> {
    await this.load()
    const thread = this.state.bots[telegramBotId]?.threads[conversationId]
    if (!thread) {
      return
    }
    if (!thread.messageIds.includes(messageId)) {
      thread.messageIds = [...thread.messageIds, messageId].slice(-MAX_MESSAGE_IDS_PER_THREAD)
    }
    thread.updatedAt = now
    this.schedulePersist()
  }

  findThreadByTopic(
    telegramBotId: string,
    chatId: number,
    threadId: number
  ): TelegramTrackedThread | null {
    const bot = this.state.bots[telegramBotId]
    if (!bot) {
      return null
    }
    return (
      Object.values(bot.threads).find(
        (t) => t.chatId === chatId && t.kind === 'topic' && t.threadId === threadId
      ) ?? null
    )
  }

  findThreadByReply(
    telegramBotId: string,
    chatId: number,
    replyMessageId: number
  ): TelegramTrackedThread | null {
    const bot = this.state.bots[telegramBotId]
    if (!bot) {
      return null
    }
    return (
      Object.values(bot.threads).find(
        (t) =>
          t.chatId === chatId &&
          t.kind === 'chain' &&
          (t.rootMessageId === replyMessageId || t.messageIds.includes(replyMessageId))
      ) ?? null
    )
  }

  async migrateChat(
    telegramBotId: string,
    oldChatId: number,
    newChatId: number
  ): Promise<{ oldConversationId: string; newConversationId: string }[]> {
    await this.load()
    const bot = this.state.bots[telegramBotId]
    if (!bot) {
      return []
    }
    const migrated: { oldConversationId: string; newConversationId: string }[] = []
    const nextThreads: Record<string, TelegramTrackedThread> = {}
    const oldToken = `:${oldChatId}:`
    const newToken = `:${newChatId}:`
    for (const [key, thread] of Object.entries(bot.threads)) {
      if (thread.chatId === oldChatId) {
        const nextId = key.replace(oldToken, newToken)
        nextThreads[nextId] = { ...thread, conversationId: nextId, chatId: newChatId }
        migrated.push({ oldConversationId: key, newConversationId: nextId })
      } else {
        nextThreads[key] = thread
      }
    }
    bot.threads = nextThreads
    bot.knownGroupChatIds = bot.knownGroupChatIds.map((id) => (id === oldChatId ? newChatId : id))
    this.schedulePersist()
    return migrated
  }

  async purgeBot(telegramBotId: string): Promise<void> {
    await this.load()
    if (!(telegramBotId in this.state.bots)) {
      return
    }
    delete this.state.bots[telegramBotId]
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
