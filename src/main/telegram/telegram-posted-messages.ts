// What `orca telegram` posted: a bot edits and deletes only that, as Telegram would let it delete other
// people's messages in a DM. Kept apart from state.json, which an older Orca rewrites without it.
import { readFile, rename } from 'node:fs/promises'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeAtomicStateFile } from './telegram-state-file'

/** Whose posts they are. Another Orca bot or owner on the same Telegram bot never inherits them. */
export type TelegramPoster = { telegramBotId: string; botId: string; ownerUserId: string }

const MAX_MESSAGES_PER_BOT = 2_000

const PostedMessagesFile = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    bots: z.record(
      z.string(),
      z.object({
        botId: z.string(),
        ownerUserId: z.string(),
        // `<chatId>:<messageId>`, oldest first.
        messages: z.array(z.string())
      })
    )
  })
)

type PostedByBot = z.infer<typeof PostedMessagesFile>['bots']

export class TelegramPostedMessages {
  private bots: PostedByBot | null = null
  /** The last save failed, so the file may still hold what was dropped here. */
  private unsaved = false
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly filePath: string) {}

  /** Rejects when it can't be saved; until a restart the post still counts as the bot's. */
  record(poster: TelegramPoster, chatId: number, messageId: number): Promise<void> {
    return this.serialized(async (bots) => {
      const { telegramBotId, botId, ownerUserId } = poster
      const messages = [...this.messagesOf(bots, poster), `${chatId}:${messageId}`]
      bots[telegramBotId] = { botId, ownerUserId, messages: messages.slice(-MAX_MESSAGES_PER_BOT) }
      await this.save(bots)
    })
  }

  has(poster: TelegramPoster, chatId: number, messageId: number): Promise<boolean> {
    return this.serialized(async (bots) =>
      this.messagesOf(bots, poster).includes(`${chatId}:${messageId}`)
    )
  }

  purge(telegramBotId: string): Promise<void> {
    return this.serialized(async (bots) => {
      if (telegramBotId in bots || this.unsaved) {
        delete bots[telegramBotId]
        await this.save(bots)
      }
    })
  }

  private messagesOf(bots: PostedByBot, { telegramBotId, botId, ownerUserId }: TelegramPoster) {
    const saved = bots[telegramBotId]
    return saved?.botId === botId && saved.ownerUserId === ownerUserId ? saved.messages : []
  }

  private serialized<T>(run: (bots: PostedByBot) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => run((this.bots ??= await this.load())))
    this.queue = next.catch(() => undefined)
    return next
  }

  private async load(): Promise<PostedByBot> {
    const raw = await readFile(this.filePath, 'utf8').catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    })
    if (raw === null) {
      return {}
    }
    try {
      return PostedMessagesFile.parse(JSON.parse(raw)).bots
    } catch {
      // Set aside like state.json, not overwritten: a newer Orca may have written it.
      await rename(this.filePath, `${this.filePath}.unreadable-${Date.now()}.bak`)
      return {}
    }
  }

  private async save(bots: PostedByBot): Promise<void> {
    this.unsaved = true
    await writeAtomicStateFile(this.filePath, JSON.stringify({ version: 1, bots }))
    this.unsaved = false
  }
}
