// Atomic async JSON state store for local Telegram bots.
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import { connectorStateFolder } from '../bots/core/profile-state-root'
import { groupIdNow, groupIds, withGroupIdsNow } from '../local-connectors/moved-groups'
import { writeAtomicStateFile } from './telegram-state-file'
import {
  emptyTelegramBotState,
  moveBotGroup,
  parsePersistedTelegramState,
  pruneSeenMessages,
  pruneSentAnswers,
  recordSentAnswerProgress,
  removePendingStatusMessage,
  TELEGRAM_SEEN_MESSAGE_TTL_MS,
  upsertPendingStatusMessage,
  type PersistedTelegramState,
  type TelegramOwnPost,
  type TelegramBotRuntimeState,
  type TelegramPendingStatusMessage,
  type TelegramReplyChoices,
  type TelegramSeenPerson,
  type TelegramTrackedThread
} from './telegram-state-codec'

export { TELEGRAM_SEEN_MESSAGE_TTL_MS } from './telegram-state-codec'

const MAX_THREADS_PER_BOT = 1_000
const MAX_MESSAGE_IDS_PER_THREAD = 200
const MAX_SEEN_PEOPLE_PER_BOT = 2_000
const MAX_GROUPS_PER_BOT = 256
const MAX_OWN_POSTS = 10
const MAX_SEEN_IN_BRIEF = 1_000
const DEFAULT_PERSIST_DEBOUNCE_MS = 50

export const defaultTelegramStatePath = (userDataPath?: string): string =>
  join(connectorStateFolder('telegram', userDataPath), 'state.json')

const newestSeen = (seen: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(seen)
      .sort(([, a], [, b]) => b - a)
      .slice(0, MAX_SEEN_IN_BRIEF)
  )

export class TelegramStateStore {
  private readonly filePath: string
  private readonly persistDebounceMs: number
  private state: PersistedTelegramState = { version: 1, bots: {} }
  private loadPromise: Promise<void> | null = null
  private dirty = false
  private saveFailing = false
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
    await rename(this.filePath, `${this.filePath}.${parsed.reason}.bak`)
    this.state = { version: 1, bots: {} }
  }

  private ensureBot(telegramBotId: string): TelegramBotRuntimeState {
    return (this.state.bots[telegramBotId] ??= emptyTelegramBotState())
  }

  getOffset = (telegramBotId: string): number => this.state.bots[telegramBotId]?.updateOffset ?? 0

  async setOffset(telegramBotId: string, nextOffset: number): Promise<void> {
    await this.load()
    const bot = this.ensureBot(telegramBotId)
    if (nextOffset <= bot.updateOffset) {
      return
    }
    bot.updateOffset = nextOffset
    this.schedulePersist()
  }

  /**
   * After a quiet week Telegram picks its next update ID at random, maybe lower. Only then is a whole
   * batch below the offset, so only then does the offset move down.
   */
  followIdRestart(telegramBotId: string, updateIds: readonly number[]): void {
    const bot = this.ensureBot(telegramBotId)
    if (updateIds.length > 0 && updateIds.every((id) => id < bot.updateOffset)) {
      bot.updateOffset = Math.min(...updateIds)
      this.schedulePersist()
    }
  }

  async claimMessage(telegramBotId: string, dedupKey: string, now = Date.now()): Promise<boolean> {
    await this.load()
    const bot = this.ensureBot(telegramBotId)
    pruneSeenMessages(bot.seenMessages, now)
    if (dedupKey in bot.seenMessages) {
      return false
    }
    bot.seenMessages[dedupKey] = now
    this.schedulePersist()
    return true
  }

  hasClaimed = (telegramBotId: string, dedupKey: string): boolean =>
    dedupKey in (this.state.bots[telegramBotId]?.seenMessages ?? {})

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
    const prev = bot.seenPeople[person.userId]
    const { seenInDm: incomingDm, ...rest } = person
    const seenInDm =
      incomingDm === true || prev?.seenInDm === true
        ? true
        : incomingDm === false && !(prev && prev.seenInDm === undefined)
          ? false
          : prev?.seenInDm
    bot.seenPeople[person.userId] = {
      ...rest,
      ...(seenInDm !== undefined ? { seenInDm } : {}),
      lastSeenAt: now
    }
    if (Object.keys(bot.seenPeople).length > MAX_SEEN_PEOPLE_PER_BOT) {
      const entries = Object.entries(bot.seenPeople).sort(
        (a, b) => b[1].lastSeenAt - a[1].lastSeenAt
      )
      bot.seenPeople = Object.fromEntries(entries.slice(0, MAX_SEEN_PEOPLE_PER_BOT))
    }
    this.schedulePersist()
  }

  listPeople = (botId: string): TelegramSeenPerson[] =>
    Object.values(this.state.bots[botId]?.seenPeople ?? {}).sort(
      (a, b) => b.lastSeenAt - a.lastSeenAt
    )

  async recordGroupChat(telegramBotId: string, heardIn: number): Promise<void> {
    await this.load()
    const chatId = this.chatIdNow(telegramBotId, heardIn)
    const bot = this.ensureBot(telegramBotId)
    if (!bot.knownGroupChatIds.includes(chatId)) {
      bot.knownGroupChatIds = [chatId, ...bot.knownGroupChatIds].slice(0, MAX_GROUPS_PER_BOT)
      this.schedulePersist()
    }
  }

  listGroupChats = (telegramBotId: string): number[] => [
    ...(this.state.bots[telegramBotId]?.knownGroupChatIds ?? [])
  ]

  async bindThread(telegramBotId: string, thread: TelegramTrackedThread): Promise<void> {
    await this.load()
    const bot = this.ensureBot(telegramBotId)
    const existing = bot.threads[thread.conversationId]
    const mergedIds = (
      existing ? [...new Set([...existing.messageIds, ...thread.messageIds])] : thread.messageIds
    ).slice(-MAX_MESSAGE_IDS_PER_THREAD)
    const lastHandledMessageId = thread.lastHandledMessageId ?? existing?.lastHandledMessageId
    bot.threads[thread.conversationId] = {
      ...thread,
      messageIds: mergedIds,
      ...(lastHandledMessageId !== undefined ? { lastHandledMessageId } : {})
    }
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
    messageId: number | readonly number[],
    now = Date.now()
  ): Promise<void> {
    await this.load()
    const thread = this.state.bots[telegramBotId]?.threads[conversationId]
    if (!thread) {
      return
    }
    const added = (Array.isArray(messageId) ? messageId : [messageId]).filter(
      (id) => !thread.messageIds.includes(id)
    )
    if (added.length > 0) {
      thread.messageIds = [...thread.messageIds, ...added].slice(-MAX_MESSAGE_IDS_PER_THREAD)
    }
    thread.updatedAt = now
    this.schedulePersist()
  }

  findThreadByTopic = (botId: string, chatId: number, threadId: number) =>
    Object.values(this.state.bots[botId]?.threads ?? {}).find(
      (t) => t.chatId === chatId && t.kind === 'topic' && t.threadId === threadId
    ) ?? null

  findThreadByReply = (botId: string, chatId: number, replyMessageId: number) =>
    Object.values(this.state.bots[botId]?.threads ?? {}).find(
      (t) =>
        t.chatId === chatId &&
        t.kind === 'chain' &&
        (t.rootMessageId === replyMessageId || t.messageIds.includes(replyMessageId))
    ) ?? null

  async migrateChat(telegramBotId: string, oldChatId: number, newChatId: number): Promise<boolean> {
    await this.load()
    const hasMoved = moveBotGroup(this.ensureBot(telegramBotId), oldChatId, newChatId)
    this.schedulePersist()
    // Before Telegram hears that it was handled, as it does not say it again.
    await this.flush()
    return hasMoved
  }

  /** Keeps the bot's own posts in a private chat since the person last wrote there. */
  async rememberPost(botId: string, chatId: number, post: TelegramOwnPost): Promise<void> {
    await this.load()
    const byChat = (this.ensureBot(botId).ownPosts ??= {})
    byChat[chatId] = [...(byChat[chatId] ?? []), post].slice(-MAX_OWN_POSTS)
    this.schedulePersist()
  }

  postsBefore = (botId: string, chatId: number, messageId: number): readonly TelegramOwnPost[] =>
    this.state.bots[botId]?.ownPosts?.[chatId]?.filter((post) => post.messageId < messageId) ?? []

  /** A chat took the person's message: the posts before it are answered, in whatever topic. */
  forgetPostsBefore(botId: string, chatId: number, messageId: number): void {
    const byChat = this.state.bots[botId]?.ownPosts
    if (byChat?.[chatId]) {
      const later = byChat[chatId].filter((post) => post.messageId > messageId)
      if (later.length > 0) {
        byChat[chatId] = later
      } else {
        delete byChat[chatId]
      }
      this.schedulePersist()
    }
  }

  /** Today's id of a group, for an id that is written down somewhere. */
  chatIdNow = (telegramBotId: string, chatId: number): number =>
    Number(groupIdNow(this.state.bots[telegramBotId]?.movedGroups ?? [], String(chatId)))

  /** Every id a group had, for what was saved with an older one. */
  chatIds = (telegramBotId: string, chatId: number): number[] =>
    groupIds(this.state.bots[telegramBotId]?.movedGroups ?? [], String(chatId)).map(Number)

  /** The bot as it has to be asked about today's groups. */
  withGroupsNow = (bot: Bot): Bot =>
    withGroupIdsNow(bot, 'telegram', (id) => this.state.bots[id]?.movedGroups ?? [])

  getAnswerProgress = (telegramBotId: string, answerKey: string) =>
    this.state.bots[telegramBotId]?.sentAnswers[answerKey]

  async saveAnswerProgress(
    telegramBotId: string,
    answerKey: string,
    progress: { chunksSent: number; posted: boolean },
    now = Date.now()
  ): Promise<void> {
    await this.load()
    recordSentAnswerProgress(this.ensureBot(telegramBotId).sentAnswers, answerKey, progress, now)
    this.schedulePersist()
  }

  replyChoices(
    telegramBotId: string,
    token: string,
    now = Date.now()
  ): TelegramReplyChoices | undefined {
    const saved = this.state.bots[telegramBotId]?.replyChoices?.[token]
    return saved && now - saved.updatedAt <= TELEGRAM_SEEN_MESSAGE_TTL_MS ? saved : undefined
  }

  async saveReplyChoices(
    telegramBotId: string,
    token: string,
    choices: TelegramReplyChoices,
    now = Date.now()
  ): Promise<void> {
    await this.load()
    const saved = (this.ensureBot(telegramBotId).replyChoices ??= {})
    // An answer keeps the question's own age.
    saved[token] = { ...choices, updatedAt: saved[token]?.updatedAt ?? now }
    pruneSentAnswers(saved, now)
    this.schedulePersist()
  }

  listPendingStatusMessages = (telegramBotId: string): TelegramPendingStatusMessage[] => [
    ...(this.state.bots[telegramBotId]?.pendingStatusMessages ?? [])
  ]

  async savePendingStatusMessage(
    telegramBotId: string,
    entry: TelegramPendingStatusMessage
  ): Promise<void> {
    await this.load()
    upsertPendingStatusMessage(this.ensureBot(telegramBotId), entry)
    this.schedulePersist()
  }

  async removePendingStatusMessage(
    telegramBotId: string,
    chatId: number,
    messageId: number
  ): Promise<void> {
    await this.load()
    if (removePendingStatusMessage(this.state.bots[telegramBotId], chatId, messageId)) {
      this.schedulePersist()
    }
  }

  /** What another computer needs to go on with it. A message that says "working" stays with this one. */
  copyBot(telegramBotId: string, isBrief: boolean): string | undefined {
    const whole = this.state.bots[telegramBotId]
    // Brief: only what keeps a message from being answered twice.
    const bot =
      whole && isBrief
        ? {
            ...emptyTelegramBotState(),
            updateOffset: whole.updateOffset,
            seenMessages: newestSeen(whole.seenMessages),
            movedGroups: whole.movedGroups,
            sentAnswers: whole.sentAnswers
          }
        : whole
    return (
      bot &&
      JSON.stringify({
        version: 1,
        bots: { [telegramBotId]: { ...bot, pendingStatusMessages: undefined } }
      })
    )
  }

  async restoreBot(telegramBotId: string, copy: string): Promise<void> {
    await this.load()
    const read = parsePersistedTelegramState(copy)
    const bot = read.ok ? read.state.bots[telegramBotId] : undefined
    if (bot) {
      this.state.bots[telegramBotId] = bot
      this.schedulePersist()
      await this.flush()
    }
  }

  /** Returns what puts back the bot's state of now. */
  async holdBot(telegramBotId: string): Promise<() => Promise<void>> {
    await this.load()
    const before = this.state.bots[telegramBotId]
    return async () => {
      if (before) {
        this.state.bots[telegramBotId] = before
      } else {
        delete this.state.bots[telegramBotId]
      }
      this.schedulePersist()
      await this.flush()
    }
  }

  async purgeBot(telegramBotId: string): Promise<void> {
    await this.load()
    if (telegramBotId in this.state.bots) {
      delete this.state.bots[telegramBotId]
      this.schedulePersist()
    }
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
    return this.persist().then(
      () => {
        this.saveFailing = false
      },
      (error: unknown) => {
        this.dirty = true
        // No retry: another server or this one's successor may have saved to the same file since.
        if (!this.saveFailing) {
          console.warn('[telegram] Failed to save state file:', error)
        }
        this.saveFailing = true
        throw error
      }
    )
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
    const run = () => writeAtomicStateFile(this.filePath, snapshot)
    this.writeQueue = this.writeQueue.then(run, run)
    return this.writeQueue
  }
}
