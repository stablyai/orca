// A bot's wishes, decided by its owner or a team admin, one step at a time. Before a yes writes the
// text, the press is noted with the whole text before and after, so after a stop the file itself says
// whether it was saved; Orca never writes it a second time.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { diffArrays } from 'diff'
import { applyBotMemoryChange, botMemoryChange } from '#shared/bot-memory-lines'
import type { Bot } from '#shared/bot-types'
import type { BotMemoryHistoryView } from '#shared/bots/soul-memory/bot-memory-history'
import type { BotWish, BotWishPage } from '#shared/bots/wishes/bot-wish'
import { BotItemError } from '../items/bot-item-error'
import type { BotMemoryRecord } from '../soul-memory/bot-memory-record'
import { botHomeFolder, type BotHomeFilesystem } from '../workspaces/bot-home'
import type { BotWishStore, StoredWish } from './bot-wish-store'
import { readBotWish, type BotWishReading } from './bot-wish-text'

type BotWishAnswer = {
  botId: string
  id: string
  yes: boolean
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
      fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'fileMissing'>
      memory: Pick<BotMemoryRecord, 'change'>
      changed: (botId: string) => void
      /** Null while this computer is signed out of Orca. */
      ownerName: () => string | null
      /** Tells the asking chat; false to try again later. */
      tell: (wish: StoredWish, bot: Bot) => Promise<boolean>
    }
  ) {}

  /** The bot's wishes nobody has decided, newest first. */
  list(botId: string): Promise<BotWish[]> {
    return this.asked(() =>
      Promise.all(
        this.ofBot(botId)
          .filter(({ decided }) => !decided)
          .map(async (wish) => viewOf(wish, wish.saving ? undefined : (await this.read(wish)).fit))
      )
    )
  }

  show(botId: string, id: string): Promise<BotWishPage> {
    return this.asked(async () => {
      const wish = this.find(botId, id)
      const { edits, decided, saving } = wish
      if (decided || saving) {
        const { text, by, at } = (decided ?? saving)!
        return { ...viewOf(wish), edits, text, ...(decided ? { decided: { by, at } } : {}) }
      }
      const { fit, ...seen } = await this.read(wish)
      return { ...viewOf(wish, fit), edits, ...seen }
    })
  }

  /** The approved changes to the soul, newest first, as the memory's history lists its own. */
  soulHistory(botId: string): Promise<BotMemoryHistoryView[]> {
    return this.asked(async () =>
      this.ofBot(botId)
        .filter(({ file, decided }) => file === 'soul' && decided?.how === 'yes')
        .map(({ id, edits, title, askedBy, decided }) => ({
          id,
          at: decided!.at,
          by: { kind: 'owner' as const, approved: { by: decided!.name ?? decided!.by, askedBy } },
          change: changedLines(edits, decided!.text),
          undoable: false,
          chat: null,
          title
        }))
        .toSorted((a, b) => b.at - a.at)
    )
  }

  decide({ botId, id, mark, yes, by, mayDecide }: BotWishAnswer): Promise<void> {
    return this.asked(async () => {
      if (!mayDecide()) {
        throw noWish()
      }
      const wish = this.find(botId, id)
      if (wish.decided) {
        const did = wish.decided.how === 'no' ? 'said no' : 'approved this'
        throw new BotItemError('item_closed', `${wish.decided.by ?? 'The owner'} already ${did}.`)
      }
      if (wish.saving) {
        throw notKnownYet()
      }
      const seen = await this.read(wish)
      if (!mayDecide()) {
        throw noWish()
      }
      const { fit, text } = seen
      if (seen.mark !== mark || (yes && !text && fit !== 'there')) {
        throw changedSince()
      }
      const at = Date.now()
      if (!yes || !text) {
        await this.put({ ...wish, decided: { how: yes ? 'there' : 'no', by, at }, owed: true })
        return
      }
      const saving = { by, name: by ?? this.deps.ownerName(), at, text }
      await this.put({ ...wish, saving })
      if (await this.saveText(wish, saving)) {
        await this.put({ ...wish, decided: { how: 'yes', ...saving }, owed: true })
        return
      }
      await this.settle()
      const now = this.find(botId, id)
      if (!now.decided) {
        throw now.saving ? notKnownYet() : changedSince()
      }
    })
  }

  /** The bot was deleted: its wishes go too. */
  forget(botId: string): Promise<void> {
    const { store } = this.deps
    return this.step(() => store.save(store.all().filter((wish) => wish.botId !== botId)))
  }

  /** Tells each chat what it has not heard yet; one that can't be reached now is tried again when
   *  requests are read or answered, when a bot's chat ends a turn, and at the next start. */
  async tellOwed(): Promise<void> {
    const owed = await this.step(async () =>
      this.deps.store.all().filter((wish) => wish.owed)
    ).catch(notSent)
    for (const wish of owed ?? []) {
      await this.tell(wish).catch(notSent)
    }
  }

  private async tell(wish: StoredWish): Promise<void> {
    const { store, tell } = this.deps
    const bot = this.botOf(wish.botId)
    if (bot && (await tell(wish, bot))) {
      await this.step(async () => {
        if (store.all().some(({ id }) => id === wish.id)) {
          await store.put({ ...wish, owed: false })
        }
      })
    }
  }

  /** A step for a caller; reading may find that a save went through, which its chat is owed. */
  private asked<T>(work: () => Promise<T>): Promise<T> {
    return this.step(work).finally(() => void this.tellOwed())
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

  /** What Orca noted right before it stopped, or before a write failed: the file alone says whether it
   *  was saved. Anything but the exact text puts the question back to a person; a file that can't be
   *  read says nothing yet. */
  private async settle(): Promise<void> {
    for (const { saving, ...wish } of this.deps.store.all()) {
      const bot = saving && this.botOf(wish.botId)
      if (!saving || !bot) {
        continue
      }
      const path = fileOf(bot, wish)
      const today = await this.deps.fs.readText(path)
      if (today !== null || (await this.deps.fs.fileMissing(path))) {
        await this.put(
          today === saving.text.after
            ? { ...wish, decided: { how: 'yes', ...saving }, owed: true }
            : wish
        )
      }
    }
  }

  private async saveText(
    wish: StoredWish,
    { text, by, name }: NonNullable<StoredWish['saving']>
  ): Promise<boolean> {
    const bot = this.botOf(wish.botId)
    try {
      if (!bot || wish.file === 'soul') {
        return !!bot && (await this.deps.fs.replaceText(fileOf(bot, wish), text.before, text.after))
      }
      const author = {
        kind: 'owner',
        approved: { by: name ?? by, askedBy: wish.askedBy }
      } as const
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
    const bot = this.botOf(wish.botId)
    const today = bot ? await this.deps.fs.readText(fileOf(bot, wish)) : null
    const seen: BotWishReading = today === null ? { fit: 'unread' } : readBotWish(wish, today)
    const shown = JSON.stringify([wish.id, wish.edits, today, seen])
    return { ...seen, mark: createHash('sha256').update(shown).digest('hex') }
  }

  /** None once the bot is gone, even if its wishes could not be deleted. */
  private ofBot(botId: string): StoredWish[] {
    const wishes = this.botOf(botId) ? this.deps.store.all() : []
    return wishes
      .filter((wish) => wish.botId === botId)
      .toSorted((a, b) => b.createdAt - a.createdAt)
  }

  private find(botId: string, id: string): StoredWish {
    const wish = this.ofBot(botId).find((entry) => entry.id === id)
    if (!wish) {
      throw noWish()
    }
    return wish
  }

  private botOf(botId: string): Bot | undefined {
    return this.deps.bots().find((entry) => entry.id === botId)
  }

  private async put(wish: StoredWish): Promise<void> {
    await this.deps.store.put(wish)
    this.deps.changed(wish.botId)
  }
}

const MAX_CHANGED_LINES = 256
const linesOf = (text = ''): string[] => text.split(/\r?\n/)

/** What a yes really changed: some of what a request names may have been there already. Past the bound,
 *  all that it names. */
function changedLines(edits: StoredWish['edits'], text?: { before: string; after: string }) {
  const hunks = diffArrays(linesOf(text?.before), linesOf(text?.after), {
    maxEditLength: MAX_CHANGED_LINES
  })
  const named = { added: edits.map(({ next }) => next), removed: edits.map(({ old }) => old) }
  const of = (kind: 'added' | 'removed') =>
    (
      hunks?.flatMap((hunk) => (hunk[kind] ? hunk.value : [])) ??
      named[kind].flatMap((lines) => linesOf(lines))
    )
      .filter((line) => line.trim())
      .map((line) => ({ line, after: null }))
  return { added: of('added'), removed: of('removed') }
}

const fileOf = (bot: Bot, { file }: Pick<StoredWish, 'file'>): string =>
  join(botHomeFolder(bot), file === 'soul' ? 'SOUL.md' : 'MEMORY.md')

function viewOf(wish: StoredWish, fit?: BotWish['fit']): BotWish {
  const { id, botId, file, title, why, askedBy, createdAt, saving, decided } = wish
  const open = saving ? 'saving' : 'open'
  const status = !decided ? open : decided.how === 'no' ? 'declined' : 'approved'
  return { id, botId, file, title, why, askedBy, createdAt, status, fit }
}

const noWish = () => new BotItemError('not_found', 'This request is not there.')
const changedSince = () =>
  new BotItemError('item_changed', 'This changed since you looked, so nothing was saved.')
const notKnownYet = () =>
  new BotItemError(
    'item_changed',
    'Orca can’t read the file now, so it can’t tell if this was saved.'
  )
const notSent = (error: unknown): void =>
  console.warn('[bots] an answer to a wish was not sent', error)
