// This host's wishes, in a file of their own: an older Orca doesn't know it and shows none.
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { BOT_MEMORY_HISTORY_DAYS } from '#shared/bots/soul-memory/bot-memory-history'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeOwnerOnlyFileDurable } from '../../filesystem/owner-only-durable-file-write'

const DAY_MS = 86_400_000
/** An approved wish says who approved a line, for as long as the memory's history does. */
const KEPT_DAYS = { yes: BOT_MEMORY_HISTORY_DAYS, no: 30, there: 30 }

const StoredWish = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    botId: z.string(),
    /** Where it was asked: only this chat hears the answer. */
    chatId: z.string(),
    file: z.enum(['soul', 'memory']),
    edits: z.array(z.object({ old: z.string(), next: z.string() })),
    title: z.string(),
    why: z.string(),
    /** `YYYY-MM-DD` of a new memory line, fixed so a yes saves what was shown. */
    date: z.string(),
    createdAt: z.number(),
    askedBy: z.string().nullable(),
    people: z.array(
      z.custom<BotRequestAsker>((one) => typeof one === 'object' && one !== null && 'kind' in one)
    ),
    /** The bot sent a new version of it. */
    reworded: z.literal(true).optional(),
    /** Words to the bot, until its new version; none: it is to combine both texts. */
    told: z
      .object({ words: z.string().nullable(), by: z.string().nullable(), at: z.number() })
      .optional(),
    /** Noted right before the text is written, until it is known whether it was. */
    saving: z
      .object({
        by: z.string().nullable(),
        /** `by`, or the owner's name then, for a history. */
        name: z.string().nullable().optional(),
        at: z.number(),
        text: z.object({ before: z.string(), after: z.string() }),
        /** Who answered, for the audit log of the team the bot was on then; absent where it was on none. */
        audit: z
          .object({
            team: z.string(),
            by: z.object({ actor: z.string().optional(), byAgent: z.literal(true).optional() })
          })
          .optional()
      })
      .optional(),
    decided: z
      .object({
        how: z.enum(['yes', 'no', 'there']),
        by: z.string().nullable(),
        name: z.string().nullable().optional(),
        at: z.number(),
        text: z.object({ before: z.string(), after: z.string() }).optional()
      })
      .optional(),
    /** The chat has not heard the answer, or the words to the bot, yet. */
    owed: z.boolean().optional()
  })
)
export type StoredWish = z.infer<typeof StoredWish>
/** Whose answer it was, and the team that hears of it. */
export type BotWishAudit = NonNullable<StoredWish['saving']>['audit']

const isKept = ({ decided }: StoredWish): boolean =>
  !decided || decided.at > Date.now() - KEPT_DAYS[decided.how] * DAY_MS

const WishesFile = lazyZodSchema(() => z.object({ v: z.literal(1), wishes: z.array(StoredWish) }))

/** Its caller loads it first, then makes one change at a time. */
export class BotWishStore {
  private loaded: readonly StoredWish[] | null = null
  private path = ''

  constructor(private readonly file: () => string) {}

  /** Rejects when the file is there and can't be read: nothing then writes over it. */
  async load(): Promise<void> {
    const path = this.file()
    if (path !== this.path) {
      this.loaded = null
      this.path = path
    }
    this.loaded ??= await readFile(path, 'utf8').then(
      (text) => WishesFile.parse(JSON.parse(text)).wishes,
      (error: unknown) => {
        if (isFileMissing(error)) {
          return []
        }
        throw error
      }
    )
  }

  all(): readonly StoredWish[] {
    return (this.loaded ?? []).filter(isKept)
  }

  async save(wishes: readonly StoredWish[]): Promise<void> {
    const kept = wishes.filter(isKept)
    // Read again if this fails: the disk may have it or not.
    this.loaded = null
    await writeOwnerOnlyFileDurable(this.path, JSON.stringify({ v: 1, wishes: kept }))
    this.loaded = kept
  }

  put(wish: StoredWish): Promise<void> {
    return this.save([...this.all().filter(({ id }) => id !== wish.id), wish])
  }
}
