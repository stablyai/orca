// A bot's wishes, decided by its owner or a team admin, one step at a time. Before a yes writes the
// text, the press is noted with the whole text before and after, so after a stop the file itself says
// whether it was saved; Orca never writes it a second time.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { applyBotMemoryChange, botMemoryChange } from '#shared/bot-memory-lines'
import type { Bot } from '#shared/bot-types'
import type { BotWish, BotWishPage, BotWishText } from '#shared/bots/wishes/bot-wish'
import { BotItemError } from '../items/bot-item-error'
import type { BotMemoryRecord } from '../soul-memory/bot-memory-record'
import { botHomeFolder, type BotHomeFilesystem } from '../workspaces/bot-home'
import type { BotWishStore, StoredWish } from './bot-wish-store'
import { readBotWish, type BotWishReading } from './bot-wish-text'

type BotWishAnswer = {
  botId: string
  id: string
  /** Of the page the person saw. */
  mark: string
  /** Their name; null for the owner. */
  by: string | null
  /** Asked again right before the answer is noted: a role can end while it waits. */
  mayDecide: () => boolean
}

export class BotWishes {
  private last: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly deps: {
      store: BotWishStore
      bots: () => readonly Bot[]
      fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText'>
      memory: Pick<BotMemoryRecord, 'change'>
      changed: (botId: string) => void
      /** Tells the asking chat; false to try again later. */
      tell: (wish: StoredWish, bot: Bot) => Promise<boolean>
    }
  ) {}

  /** The bot's wishes nobody has decided, newest first. */
  list(botId: string): Promise<BotWish[]> {
    return this.step(() =>
      Promise.all(
        this.ofBot(botId)
          .filter(({ decided }) => !decided)
          .map(async (wish) => viewOf(wish, (await this.read(wish)).fit))
      )
    )
  }

  show(botId: string, id: string): Promise<BotWishPage> {
    return this.step(async () => {
      const wish = this.find(botId, id)
      const { edits, told, decided } = wish
      if (decided) {
        const { text, by, at } = decided
        return { ...viewOf(wish), edits, text, decided: { by, at } }
      }
      const { fit, ...seen } = await this.read(wish)
      return { ...viewOf(wish, fit), edits, told, ...seen }
    })
  }

  decide(answer: BotWishAnswer & { yes: boolean }): Promise<void> {
    return this.answer(answer, async (wish, { fit, text }) => {
      const { yes, by } = answer
      if (yes && !text && fit !== 'there') {
        throw changedSince()
      }
      const how = !yes ? 'no' : text ? 'yes' : 'there'
      const decided = { how, by, at: Date.now(), text, done: how !== 'yes' } as const
      await this.put({ ...wish, decided, owed: true })
      if (decided.done || !text) {
        return
      }
      if (await this.saveText(wish, text, by)) {
        await this.put({ ...wish, decided: { ...decided, done: true }, owed: true })
        return
      }
      await this.settle()
      if (!this.find(wish.botId, wish.id).decided?.done) {
        throw changedSince()
      }
    })
  }

  /** Words to the bot, which are never a yes; null asks it to combine both versions. */
  say(answer: BotWishAnswer & { words: string | null }): Promise<void> {
    const { words, by } = answer
    return this.answer(answer, (wish) =>
      this.put({ ...wish, told: { words, by, at: Date.now() }, owed: true })
    )
  }

  /** The bot was deleted: its wishes go too. */
  forget(botId: string): Promise<void> {
    const { store } = this.deps
    return this.step(() => store.save(store.all().filter((wish) => wish.botId !== botId)))
  }

  /** Tells each chat what it has not heard yet; what fails now goes with the next answer or start. */
  async tellOwed(): Promise<void> {
    try {
      const owed = await this.step(async () => this.deps.store.all().filter((wish) => wish.owed))
      for (const wish of owed) {
        const bot = this.botOf(wish)
        if (bot && (await this.deps.tell(wish, bot))) {
          await this.step(async () => {
            // An answer given meanwhile is owed itself.
            if (this.deps.store.all().some((entry) => isDeepStrictEqual(entry, wish))) {
              await this.deps.store.put({ ...wish, owed: false })
            }
          })
        }
      }
    } catch (error) {
      console.warn('[bots] an answer to a wish was not sent', error)
    }
  }

  private step<T>(work: () => Promise<T>): Promise<T> {
    const run = this.last.then(async () => {
      await this.deps.store.load()
      await this.settle()
      return work()
    })
    this.last = run.catch(() => {})
    return run
  }

  private answer(
    { botId, id, mark, mayDecide }: BotWishAnswer,
    note: (wish: StoredWish, seen: BotWishReading) => Promise<void>
  ): Promise<void> {
    return this.step(async () => {
      if (!mayDecide()) {
        throw noWish()
      }
      const wish = this.find(botId, id)
      if (wish.decided) {
        const did = wish.decided.how === 'no' ? 'said no' : 'approved this'
        throw new BotItemError('item_closed', `${wish.decided.by ?? 'The owner'} already ${did}.`)
      }
      const seen = await this.read(wish)
      if (!mayDecide()) {
        throw noWish()
      }
      if (seen.mark !== mark) {
        throw changedSince()
      }
      await note(wish, seen)
    }).finally(() => void this.tellOwed())
  }

  /** What Orca noted right before it stopped, or before a write failed: the file alone says whether it
   *  was saved. Anything but the exact text puts the question back to a person. */
  private async settle(): Promise<void> {
    for (const wish of this.deps.store.all()) {
      const { decided, ...open } = wish
      const today = decided?.done === false ? await this.today(wish) : null
      if (decided && today !== null) {
        await this.put(
          today === decided.text?.after
            ? { ...wish, decided: { ...decided, done: true } }
            : { ...open, owed: false }
        )
      }
    }
  }

  private async saveText(wish: StoredWish, text: BotWishText, by: string | null): Promise<boolean> {
    const bot = this.botOf(wish)
    try {
      if (!bot || wish.file === 'soul') {
        return !!bot && (await this.deps.fs.replaceText(fileOf(bot, wish), text.before, text.after))
      }
      const author = { kind: 'owner', approved: { by, askedBy: wish.askedBy } } as const
      await this.deps.memory.change(bot.id, botHomeFolder(bot), author, (today) => {
        const change = botMemoryChange(text.before, text.after)
        if (today !== text.before || applyBotMemoryChange(today, change) !== text.after) {
          throw changedSince()
        }
        return change
      })
      return true
    } catch (error) {
      console.warn('[bots] an approved wish was not saved', error)
      return false
    }
  }

  private async read(wish: StoredWish): Promise<BotWishReading & { mark: string }> {
    const today = await this.today(wish)
    const approved = this.ofBot(wish.botId)
      .filter(({ file, decided }) => file === wish.file && decided?.how === 'yes' && decided.done)
      .toSorted((a, b) => a.decided!.at - b.decided!.at)
      .flatMap(({ edits, askedBy }) => edits.map((edit) => ({ ...edit, askedBy })))
    const seen: BotWishReading =
      today === null ? { fit: 'unread' } : readBotWish(wish, today, approved)
    const shown = JSON.stringify([wish.id, wish.version, today, seen])
    return { ...seen, mark: createHash('sha256').update(shown).digest('hex') }
  }

  private ofBot(botId: string): StoredWish[] {
    const wishes = this.deps.store.all().filter((wish) => wish.botId === botId)
    return wishes.toSorted((a, b) => b.createdAt - a.createdAt)
  }

  private find(botId: string, id: string): StoredWish {
    const wish = this.ofBot(botId).find((entry) => entry.id === id)
    if (!wish) {
      throw noWish()
    }
    return wish
  }

  private botOf({ botId }: StoredWish): Bot | undefined {
    return this.deps.bots().find((entry) => entry.id === botId)
  }

  private async today(wish: StoredWish): Promise<string | null> {
    const bot = this.botOf(wish)
    return bot ? this.deps.fs.readText(fileOf(bot, wish)) : null
  }

  private async put(wish: StoredWish): Promise<void> {
    await this.deps.store.put(wish)
    this.deps.changed(wish.botId)
  }
}

const fileOf = (bot: Bot, { file }: StoredWish): string =>
  join(botHomeFolder(bot), file === 'soul' ? 'SOUL.md' : 'MEMORY.md')

function viewOf(wish: StoredWish, fit?: BotWish['fit']): BotWish {
  const { id, botId, file, title, why, askedBy, createdAt, told, decided } = wish
  const open = told ? 'told' : 'open'
  const status = !decided ? open : decided.how === 'no' ? 'declined' : 'approved'
  return { id, botId, file, title, why, askedBy, createdAt, status, fit }
}

const noWish = () => new BotItemError('not_found', 'This request is not there.')
const changedSince = () =>
  new BotItemError('item_changed', 'This changed since you looked, so nothing was saved.')
