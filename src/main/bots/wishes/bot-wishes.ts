// A bot's wishes, decided by its owner or a team admin, one step at a time. Before a yes writes the
// text, the press is noted with the whole text before and after, so after a stop the file itself says
// whether it was saved; Orca never writes it a second time.
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { diffArrays } from 'diff'
import { applyBotMemoryChange, botMemoryChange, botMemoryDate } from '#shared/bot-memory-lines'
import type { Bot } from '#shared/bot-types'
import { whoAsked } from '#shared/bots/access/bot-acts-for'
import { botAccountDisplayName } from '#shared/bots/chats/bot-home-of'
import { botShareJoined } from '#shared/bots/sharing/bot-team-shares'
import type { BotMemoryHistoryView } from '#shared/bots/soul-memory/bot-memory-history'
import { BOT_WISH_LIMITS, type BotWish, type BotWishPage } from '#shared/bots/wishes/bot-wish'
import { BotItemError } from '../items/bot-item-error'
import type { BotMemoryRecord } from '../soul-memory/bot-memory-record'
import type { BotSoulRecord } from '../soul-memory/bot-soul-record'
import { deciderForBot } from '../team-share/name-for-bot'
import { teammateOf } from '../turns/bot-turn-audience'
import { botHomeFolder, type BotHomeFilesystem } from '../workspaces/bot-home'
import type { BotWishAudit, BotWishStore, StoredWish } from './bot-wish-store'
import { readBotWish, readNewerLine, type BotWishReading } from './bot-wish-text'

type BotWishWords = Pick<StoredWish, 'botId' | 'chatId' | 'file' | 'edits' | 'title' | 'why'>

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
      fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'fileMissing'>
      memory: Pick<BotMemoryRecord, 'change'>
      soul: Pick<BotSoulRecord, 'wrote'>
      changed: (botId: string) => void
      /** Whose call this is, for the bot's team. */
      audit: (botId: string) => BotWishAudit
      /** One was approved or declined, at once or as it is found out later. */
      decided: (wish: StoredWish, audit: BotWishAudit) => void
      onTeam: (botId: string) => boolean
      /** Null while this computer is signed out of Orca. */
      ownerName: () => string | null
      /** Whether mail to the asking chat goes out now. */
      reaches: (wish: StoredWish, bot: Bot) => Promise<boolean>
      /** Tells the asking chat; `later` when it can't be reached now. */
      tell: (wish: StoredWish, bot: Bot) => Promise<'done' | 'later' | 'closed'>
    }
  ) {}

  /** The bot's wishes nobody has decided, newest first. */
  list(botId: string): Promise<BotWish[]> {
    return this.asked(() =>
      Promise.all(
        this.ofBot(botId)
          .filter(({ decided }) => !decided)
          .map(async (wish) =>
            viewOf(this.named(wish), wish.saving ? undefined : (await this.read(wish)).fit)
          )
      )
    )
  }

  show(botId: string, id: string): Promise<BotWishPage> {
    return this.asked(async () => {
      const wish = this.find(botId, id)
      const { edits, decided, saving, told } = wish
      if (decided || saving) {
        const { text, by, at } = (decided ?? saving)!
        return {
          ...viewOf(this.named(wish)),
          edits,
          text,
          ...(decided ? { decided: { by, at } } : {})
        }
      }
      const { fit, ...seen } = await this.read(wish)
      return { ...viewOf(this.named(wish), fit), edits, told, ...seen }
    })
  }

  /** The approved changes to the soul, newest first, as the memory's history lists its own. */
  soulHistory(botId: string): Promise<BotMemoryHistoryView[]> {
    return this.asked(async () =>
      this.ofBot(botId)
        .filter(({ file, decided }) => file === 'soul' && decided?.how === 'yes')
        .map((wish) => this.named(wish))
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

  /** The bot asks; `again`: the same people's same request from this chat already waits. */
  make(
    words: BotWishWords & Pick<StoredWish, 'askedBy' | 'people'>
  ): Promise<{ id: string; again: boolean }> {
    return this.asked(async () => {
      const key = ({ chatId, file, edits, people }: typeof words) => ({
        chatId,
        file,
        edits,
        people
      })
      const same = this.ofBot(words.botId).find(
        (wish) => !wish.decided && isDeepStrictEqual(key(wish), key(words))
      )
      if (same) {
        return { id: same.id, again: true }
      }
      const now = new Date()
      const wish = {
        ...words,
        id: randomUUID(),
        date: botMemoryDate(now),
        createdAt: now.getTime()
      }
      await this.assertFits(wish)
      await this.put(wish)
      return { id: wish.id, again: false }
    })
  }

  /** The bot's new version of a request of the same chat: it needs a yes of its own. */
  reword(requestId: string, { botId, chatId, file, ...words }: BotWishWords): Promise<string> {
    return this.asked(async () => {
      const [id = '', answer] = requestId.split('.')
      const { told, owed: _owed, ...wish } = this.waiting(botId, id)
      if (wish.chatId !== chatId || wish.file !== file) {
        throw noWish()
      }
      if ((told && String(told.at)) !== answer) {
        throw new BotItemError(
          'item_changed',
          'This request changed since that answer, so nothing was sent. If a newer answer comes to this chat, send a version that follows it.'
        )
      }
      const next = { ...wish, ...words, reworded: true as const }
      await this.assertFits(next)
      await this.put(next)
      return id
    })
  }

  /** Words to the bot, which are never a yes; none ask it to combine both texts. */
  say({ words, by, ...answer }: BotWishAnswer & { words: string | null }): Promise<void> {
    return this.asked(async () => {
      const { wish } = await this.answered(answer)
      const bot = this.botOf(answer.botId)
      if (!bot || !(await this.deps.reaches(wish, bot))) {
        throw new BotItemError(
          'item_closed',
          'Orca can’t reach the chat this was asked in, so your answer was not sent. You can still approve or decline it.'
        )
      }
      if (!answer.mayDecide()) {
        throw noWish()
      }
      await this.put({ ...wish, told: { words, by, at: Date.now() }, owed: true })
    })
  }

  decide({ yes, by, ...answer }: BotWishAnswer & { yes: boolean }): Promise<void> {
    return this.asked(async () => {
      const { botId, id } = answer
      const {
        wish,
        seen: { fit, text }
      } = await this.answered(answer)
      if (yes && !text && fit !== 'there') {
        throw changedSince()
      }
      const at = Date.now()
      const audit = this.deps.audit(botId)
      if (!yes || !text) {
        await this.putDecided({ ...wish, decided: { how: yes ? 'there' : 'no', by, at } }, audit)
        return
      }
      const saving = { by, name: by ?? this.deps.ownerName(), at, text }
      await this.put({ ...wish, saving: { ...saving, audit } })
      if (await this.saveText(wish, saving)) {
        await this.putDecided({ ...wish, decided: { how: 'yes', ...saving } }, audit)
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
    const went = bot ? await tell(wish, bot) : 'later'
    if (went !== 'later') {
      await this.step(async () => {
        // An answer given meanwhile is owed itself.
        if (store.all().some((now) => isDeepStrictEqual(now, wish))) {
          const { told, ...open } = wish
          // Words nobody heard leave the request to whoever decides, in sight.
          await (told && !wish.decided && went === 'closed'
            ? this.put({ ...open, owed: false })
            : store.put({ ...wish, owed: false }))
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
      const { audit, ...saved } = saving
      const path = fileOf(bot, wish)
      const today = await this.deps.fs.readText(path)
      if (today !== null || (await this.deps.fs.fileMissing(path))) {
        await (today === saving.text.after
          ? this.putDecided({ ...wish, decided: { how: 'yes', ...saved } }, audit)
          : this.put(wish))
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
        if (!bot) {
          return false
        }
        try {
          return await this.deps.fs.replaceText(fileOf(bot, wish), text.before, text.after)
        } finally {
          // Also after a failure, which can come once the text is in place.
          this.deps.soul.wrote(bot.id, botHomeFolder(bot), { kind: 'wish' }, text)
        }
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

  private async answered({ botId, id, mark, mayDecide }: Omit<BotWishAnswer, 'by'>) {
    if (!mayDecide()) {
      throw noWish()
    }
    const wish = this.waiting(botId, id)
    const seen = await this.read(wish)
    if (!mayDecide()) {
      throw noWish()
    }
    if (seen.mark !== mark) {
      throw changedSince()
    }
    return { wish, seen }
  }

  private waiting(botId: string, id: string): StoredWish {
    const wish = this.find(botId, id)
    if (wish.decided) {
      const did = wish.decided.how === 'no' ? 'said no' : 'approved this'
      const who = deciderForBot(wish.decided.by, 'The owner')
      throw new BotItemError('item_closed', `${who} already ${did}.`)
    }
    if (wish.saving) {
      throw notKnownYet()
    }
    return wish
  }

  private async assertFits(wish: StoredWish): Promise<void> {
    const { edits, file } = wish
    const length = edits.reduce((sum, { old, next }) => sum + old.length + next.length, 0)
    if (length > BOT_WISH_LIMITS.text) {
      throw new BotItemError('invalid_argument', 'This change is too long. Ask for it in parts.')
    }
    const { fit } = await this.read(wish)
    if (fit !== 'fits') {
      throw new BotItemError('invalid_argument', NO_FIT[fit](file))
    }
  }

  private async read(wish: StoredWish): Promise<BotWishReading & { mark: string }> {
    const bot = this.botOf(wish.botId)
    const today = bot ? await this.deps.fs.readText(fileOf(bot, wish)) : null
    const read: BotWishReading = today === null ? { fit: 'unread' } : readBotWish(wish, today)
    const seen =
      today !== null && read.fit === 'changed'
        ? {
            ...read,
            ...readNewerLine(
              wish,
              today,
              this.ofBot(wish.botId).map((one) => this.named(one))
            )
          }
        : read
    const { id, edits, title, why, told } = wish
    const shown = JSON.stringify([id, edits, title, why, told, today, seen])
    return { ...seen, mark: createHash('sha256').update(shown).digest('hex') }
  }

  /** As the owner and admins see it: whoever asked without a name, as the Share window names them. Their mail
   *  is never stored here, nor told to the bot. */
  private named(wish: StoredWish): StoredWish {
    const shares = this.botOf(wish.botId)?.shares ?? []
    const onTeam = this.deps.onTeam(wish.botId)
    const unnamed = whoAsked(wish.people).filter((one) => one.kind === 'person' && !one.name)
    const names = unnamed.flatMap((one) => {
      const share = shares.find(
        (entry) =>
          entry.kind === 'account' &&
          botShareJoined(entry) &&
          entry.accountId === teammateOf(one, onTeam)?.accountId
      )
      return botAccountDisplayName(share) ?? []
    })
    return wish.askedBy ? wish : { ...wish, askedBy: [...new Set(names)].join(', ') || null }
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

  private async putDecided(wish: StoredWish, audit: BotWishAudit): Promise<void> {
    await this.put({ ...wish, owed: true })
    this.deps.decided(wish, audit)
  }

  private async put(wish: StoredWish): Promise<void> {
    await this.deps.store.put(wish)
    this.deps.changed(wish.botId)
  }
}

const MAX_CHANGED_LINES = 256
const linesOf = (text = ''): string[] => text.split(/\r?\n/)

/** An edit without the same beginning and the same end, the rest in its order. */
function middleOf(edit: StoredWish['edits'][number]) {
  const [old, next] = [linesOf(edit.old), linesOf(edit.next)]
  const shorter = Math.min(old.length, next.length)
  let start = 0
  while (start < shorter && old[start] === next[start]) {
    start += 1
  }
  let end = 0
  while (end < shorter - start && old.at(-1 - end) === next.at(-1 - end)) {
    end += 1
  }
  return {
    removed: old.slice(start, old.length - end),
    added: next.slice(start, next.length - end)
  }
}

/** What a yes really changed: some of what a request names may have been there already. Past the bound,
 *  all that it names between the same beginning and end. */
function changedLines(edits: StoredWish['edits'], text?: { before: string; after: string }) {
  const hunks = diffArrays(linesOf(text?.before), linesOf(text?.after), {
    maxEditLength: MAX_CHANGED_LINES
  })
  const of = (kind: 'added' | 'removed') =>
    (
      hunks?.flatMap((hunk) => (hunk[kind] ? hunk.value : [])) ??
      edits.flatMap((edit) => middleOf(edit)[kind])
    )
      .filter((line) => line.trim())
      .map((line) => ({ line, after: null }))
  return { added: of('added'), removed: of('removed') }
}

const fileOf = (bot: Bot, { file }: Pick<StoredWish, 'file'>): string =>
  join(botHomeFolder(bot), file === 'soul' ? 'SOUL.md' : 'MEMORY.md')

function viewOf(wish: StoredWish, fit?: BotWish['fit']): BotWish {
  const { id, botId, file, title, why, askedBy, createdAt, saving, told, decided } = wish
  const open = saving ? 'saving' : told ? 'told' : 'open'
  const status = !decided ? open : decided.how === 'no' ? 'declined' : 'approved'
  return { id, botId, file, title, why, askedBy, createdAt, status, fit }
}

const NO_FIT = {
  there: (file: string) => `Your ${file} already has this. There is nothing to ask for.`,
  changed: (file: string) =>
    file === 'soul'
      ? 'Copy whole lines from SOUL.md into --old exactly as they stand there; they must be there once. A line to add must not be there yet.'
      : 'Copy one whole line from MEMORY.md into --old exactly as it stands there. Ask for one line at a time.',
  unread: (file: string) => `Your ${file} can’t be read now. Try again later.`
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
