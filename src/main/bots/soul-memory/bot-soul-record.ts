// The one place a bot's SOUL.md is changed through, or seen to have changed: SOUL.md as Orca last saw it,
// per bot, and who made it so. Nothing is kept on the disk: a change made while Orca is closed is not seen.
import { join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import { botHomeFolder, type BotHomeFilesystem } from '../workspaces/bot-home'

export type BotSoulAuthor =
  /** Whoever's call saves the file: the owner, or somebody with full access. */
  | { kind: 'editor' }
  /** A request somebody said yes to. */
  | { kind: 'wish'; id: string }
  /** The bot, in this turn of this chat. */
  | { kind: 'chat'; sessionId: string; turnItemId?: string }
  /** Another program, or nobody Orca knows. */
  | { kind: 'outside' }

export type BotSoulChange = { botId: string; before: string; after: string; by: BotSoulAuthor }

export class BotSoulRecord {
  private readonly seen = new Map<string, string>()
  /** Counts each bot's changes, and both ends of a write: a read started before one is an old one. */
  private readonly versions = new Map<string, number>()
  private readonly writing = new Map<string, number>()
  private readonly listeners = new Set<(change: BotSoulChange) => void>()

  constructor(private readonly fs: Pick<BotHomeFilesystem, 'replaceText'>) {}

  onChanged(listener: (change: BotSoulChange) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Writes `after` only while the file still holds `before`; false when it changed meanwhile. */
  async replace(
    bot: Pick<Bot, 'id' | 'folder'>,
    before: string,
    after: string,
    by: BotSoulAuthor
  ): Promise<boolean> {
    this.writing.set(bot.id, (this.writing.get(bot.id) ?? 0) + 1)
    this.moveOn(bot.id)
    try {
      const wrote = await this.fs.replaceText(join(botHomeFolder(bot), 'SOUL.md'), before, after)
      if (wrote) {
        this.saved(bot.id, before, after, by)
      }
      return wrote
    } finally {
      this.writing.set(bot.id, (this.writing.get(bot.id) ?? 1) - 1)
      this.moveOn(bot.id)
    }
  }

  /** A save that landed, and the text it replaced: what differs from the one seen before that is not its own. */
  saved(botId: string, before: string, after: string, by: BotSoulAuthor): void {
    // A read was faster and has told of it.
    if (this.seen.get(botId) !== after) {
      this.see(botId, before, { kind: 'outside' })
      this.see(botId, after, by)
    }
  }

  /** What a launch read, where the record starts if nothing was seen before; it can be old by now. */
  started(botId: string, text: string): void {
    if (!this.seen.has(botId)) {
      this.see(botId, text, { kind: 'outside' })
    }
  }

  /** Taken before a read whose text goes to `found`. */
  version(botId: string): number {
    return this.versions.get(botId) ?? 0
  }

  /** What the file held when it was read at `version`; nothing if it changed through here since. */
  found(botId: string, text: string, by: BotSoulAuthor, version: number): void {
    if (version === this.version(botId) && !this.writing.get(botId)) {
      this.see(botId, text, by)
    }
  }

  private moveOn(botId: string): void {
    this.versions.set(botId, this.version(botId) + 1)
  }

  private see(botId: string, text: string, by: BotSoulAuthor): void {
    const before = this.seen.get(botId)
    if (before !== text) {
      this.seen.set(botId, text)
      this.moveOn(botId)
    }
    if (before !== undefined && before !== text) {
      for (const listener of this.listeners) {
        listener({ botId, before, after: text, by })
      }
    }
  }

  /** Whether `text` is another than the last one seen. */
  isNew(botId: string, text: string): boolean {
    return this.seen.get(botId) !== text
  }

  removed(botId: string): void {
    this.seen.delete(botId)
  }
}
