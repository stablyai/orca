// Where each share comes from and the role it gives, by share id, in a file of its own: an older Orca
// drops fields it doesn't know when it saves a share, and would turn every Member into full access.
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import { botAccountDisplayName } from '#shared/bots/chats/bot-home-of'
import {
  botShareAccessOf,
  BotShareOriginSchema,
  type BotShareAccess,
  type BotShareOrigin
} from '#shared/bots/sharing/bot-share-role'
import { botShareUsable, type BotAccountShare } from '#shared/bots/sharing/bot-team-shares'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'

const RolesFile = lazyZodSchema(() =>
  z.object({ v: z.literal(1), shares: z.record(z.string(), z.unknown()) })
)

type SharedBots = readonly Pick<Bot, 'id' | 'shares'>[]
type Person = { botId: string; accountId: string }

const samePerson = (a: Person, b: Person) => a.botId === b.botId && a.accountId === b.accountId
// A finished sign-in is never taken off, so only a person's newest are kept.
const MAX_SIGN_INS = 20

export class BotShareRoles {
  private loaded: Map<string, BotShareOrigin> | null = null
  /** The file is there but can't be read: nobody is known to be more than a Member. */
  private unreadable = false
  private writing: Promise<void> = Promise.resolve()
  private readonly accessListeners = new Set<(people: readonly Person[]) => void>()
  private signIns: { person: Person; end: () => unknown }[] = []

  constructor(
    private readonly deps: {
      /** Resolved on first use: the profile folder is not known when the runtime is built. */
      file: () => string
      bots: () => SharedBots
      /** After roles changed: the shared bots read differently. */
      changed: () => void
    }
  ) {}

  /** The one decision: what this person may do with this bot, now. */
  accessOf(person: Person): BotShareAccess {
    const share = this.shareOf(person)
    if (!share) {
      return 'none'
    }
    const access = botShareAccessOf(this.origins().get(share.shareId))
    return this.unreadable ? 'member' : access
  }

  /** Absent for a share made by hand. */
  originOf(shareId: string): BotShareOrigin | undefined {
    return this.origins().get(shareId)
  }

  /** The person's role in the team; absent when the bot was shared with them by hand. */
  roleOf(person: Person): BotShareOrigin['role'] | undefined {
    const share = this.shareOf(person)
    const role = share && this.origins().get(share.shareId)?.role
    return this.unreadable ? 'member' : role
  }

  /** Who a Member is sent to: the bot's owner, then the team's owners and admins it is shared with. */
  adminNames(botId: string, ownerName: string | null): string[] {
    const shares = this.deps.bots().find((bot) => bot.id === botId)?.shares ?? []
    const names = shares.flatMap((share) => {
      const role = this.origins().get(share.shareId)?.role
      return share.kind === 'account' && botShareUsable(share) && role && role !== 'member'
        ? (botAccountDisplayName(share) ?? [])
        : []
    })
    return [...new Set([...(ownerName ? [ownerName] : []), ...names])]
  }

  /** Saves where shares come from; null forgets one. Save a new share's origin before the share itself,
   *  so it never counts as made by hand. */
  async save(origins: Readonly<Record<string, BotShareOrigin | null>>): Promise<void> {
    const next = new Map(this.origins())
    if (this.unreadable) {
      throw new Error(`Cannot read ${this.deps.file()}; refusing to overwrite it.`)
    }
    for (const [shareId, origin] of Object.entries(origins)) {
      if (origin) {
        next.set(shareId, origin)
      } else {
        next.delete(shareId)
      }
    }
    // Counts at once: what it ends does not wait for the disk.
    const before = this.origins()
    this.loaded = next
    const people = this.deps
      .bots()
      .flatMap((bot) =>
        (bot.shares ?? []).flatMap((share) =>
          share.kind === 'account' &&
          botShareAccessOf(before.get(share.shareId)) !== botShareAccessOf(next.get(share.shareId))
            ? [{ botId: bot.id, accountId: share.accountId }]
            : []
        )
      )
    if (people.length > 0) {
      this.endSignIns()
      this.accessListeners.forEach((listener) => listener(people))
    }
    this.deps.changed()
    const write = this.writing.then(async () => {
      const shares = Object.fromEntries(this.origins())
      await writeSecureFileAsync(this.deps.file(), JSON.stringify({ v: 1, shares }, null, 2), {
        durable: true
      })
    })
    this.writing = write.catch(() => {})
    await write
  }

  /** Told whose access a saved role changed, so what they have open starts again with the new one. */
  onAccessChanged(listener: (people: readonly Person[]) => void): () => void {
    this.accessListeners.add(listener)
    return () => this.accessListeners.delete(listener)
  }

  /** `end` stops a connector sign-in this person started, once they may no longer change the bot. */
  endWithAccess(person: Person, end: () => unknown): void {
    const theirs = this.signIns.filter((entry) => samePerson(entry.person, person))
    const oldest = theirs.length >= MAX_SIGN_INS ? theirs[0] : undefined
    this.signIns = [...this.signIns.filter((entry) => entry !== oldest), { person, end }]
    this.endSignIns()
  }

  /** Ends the sign-ins of everyone who lost full access, by a role or by losing the share. */
  endSignIns(): void {
    const lost = this.signIns.filter(({ person }) => this.accessOf(person) !== 'full')
    if (lost.length === 0) {
      return
    }
    this.signIns = this.signIns.filter((entry) => !lost.includes(entry))
    for (const { end } of lost) {
      // One already finished or gone may throw; the others still end.
      void Promise.resolve()
        .then(end)
        .catch((error: unknown) => console.warn('[bots] a sign-in did not end', error))
    }
  }

  private shareOf({ botId, accountId }: Person): BotAccountShare | undefined {
    return this.deps
      .bots()
      .find((bot) => bot.id === botId)
      ?.shares?.find(
        (share): share is BotAccountShare =>
          share.kind === 'account' && share.accountId === accountId && botShareUsable(share)
      )
  }

  private origins(): Map<string, BotShareOrigin> {
    if (!this.loaded) {
      this.loaded = this.read()
    }
    return this.loaded
  }

  private read(): Map<string, BotShareOrigin> {
    try {
      const { shares } = RolesFile.parse(JSON.parse(readFileSync(this.deps.file(), 'utf8')))
      return new Map(
        Object.entries(shares).map(([shareId, origin]) => [
          shareId,
          BotShareOriginSchema.safeParse(origin).data ?? {
            from: 'team',
            orgId: '?',
            role: 'member'
          }
        ])
      )
    } catch (error) {
      if (!isFileMissing(error)) {
        this.unreadable = true
        console.error('[bots] could not read who may change shared bots; nobody else can:', error)
      }
      return new Map()
    }
  }
}
