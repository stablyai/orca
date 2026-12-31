// A bot's custom emoji pictures: files in its home, named by their bytes, which its record lists by name.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import {
  BOT_CUSTOM_EMOJI_MAX_BYTES,
  BOT_CUSTOM_EMOJI_MAX_COUNT,
  BotCustomEmojiVersionSchema,
  botCustomEmojiImageType
} from '#shared/bots/emoji/bot-custom-emoji'
import type { BotEdit } from '../core/bot-controller-store'
import { assertBotHomePresent, assertBotOwnsHome, botHomeFolder } from '../workspaces/bot-home'
import type { BotHomeFilesystem } from '../workspaces/bot-home'

const EMOJI_FOLDER = 'emoji'

function versionOf(image: Uint8Array): string {
  return createHash('sha256').update(image).digest('hex').slice(0, 32)
}

export class BotCustomEmojiFiles {
  // A removal deletes its file after the record is saved, so a picture added meanwhile must wait.
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly deps: {
      filesystem: BotHomeFilesystem
      botsRoot: () => string
      /** Throws for an unknown bot. */
      bot: (botId: string) => Bot
      update: (botId: string, edit: BotEdit) => Promise<Bot>
    }
  ) {}

  /** Adds the picture under `name`, or replaces that name's picture. */
  set(botId: string, name: string, image: Uint8Array): Promise<Bot> {
    return this.queue(async () => {
      if (!botCustomEmojiImageType(image)) {
        throw new Error('bot_emoji_invalid')
      }
      // Loaded here: a static import puts the names in small workers' bundles, over their size budget.
      const { getGitHubEmojiNames } = await import('#shared/markdown/chat-emoji-shortcodes')
      // Chat draws these names as the standard emoji, so a picture there would mean two things.
      if (getGitHubEmojiNames().has(name)) {
        throw new Error('bot_emoji_standard_name')
      }
      const bot = this.deps.bot(botId)
      const version = versionOf(image)
      const customEmoji = [
        ...(bot.customEmoji ?? []).filter((entry) => entry.name !== name),
        { name, version }
      ]
      if (customEmoji.length > BOT_CUSTOM_EMOJI_MAX_COUNT) {
        throw new Error('bot_emoji_full')
      }
      const { filesystem } = this.deps
      const home = botHomeFolder(bot, this.deps.botsRoot())
      await assertBotHomePresent(home, filesystem)
      await assertBotOwnsHome(filesystem, home, botId)
      await filesystem.makeDirectory(join(home, EMOJI_FOLDER))
      await filesystem.replaceBytes(join(home, EMOJI_FOLDER, version), image)
      return this.save(bot, customEmoji)
    })
  }

  remove(botId: string, name: string): Promise<Bot> {
    return this.queue(async () => {
      const bot = this.deps.bot(botId)
      return this.save(
        bot,
        (bot.customEmoji ?? []).filter((entry) => entry.name !== name)
      )
    })
  }

  /** Null when the file is gone, or no longer the picture that was added. */
  async read(botId: string, version: string): Promise<{ type: string; image: Buffer } | null> {
    const bot = this.deps.bot(botId)
    if (!bot.customEmoji?.some((entry) => entry.version === version)) {
      return null
    }
    const { filesystem } = this.deps
    const path = join(botHomeFolder(bot, this.deps.botsRoot()), EMOJI_FOLDER, version)
    // The bot can write in its home: never load whatever size of file it may have left there.
    const size = (await filesystem.statFile(path))?.size ?? Infinity
    const image = size <= BOT_CUSTOM_EMOJI_MAX_BYTES ? await filesystem.readBytes(path) : null
    const type = image && versionOf(image) === version ? botCustomEmojiImageType(image) : null
    return image && type ? { type, image } : null
  }

  private async save(before: Bot, customEmoji: NonNullable<Bot['customEmoji']>): Promise<Bot> {
    const { filesystem } = this.deps
    const saved = await this.deps.update(before.id, { customEmoji })
    const folder = join(botHomeFolder(before, this.deps.botsRoot()), EMOJI_FOLDER)
    // Best effort: a picture left behind is never read, and the next save tries it again.
    try {
      for (const file of await filesystem.listNames(folder)) {
        if (
          BotCustomEmojiVersionSchema.safeParse(file).success &&
          !customEmoji.some((entry) => entry.version === file)
        ) {
          await filesystem.removeTree(join(folder, file))
        }
      }
    } catch (error) {
      console.warn('[bots] could not remove an unused emoji picture', error)
    }
    return saved
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work)
    this.tail = run.catch(() => undefined)
    return run
  }
}
