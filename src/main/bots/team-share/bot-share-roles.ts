// What each person a bot is shared with may do with it: everything for one it was shared with by hand,
// the team's role for one on the bot's team. The teams are in a file of their own: an older Orca drops
// fields it doesn't know when it saves a bot.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import {
  BotTeamSchema,
  isTeamShareId,
  teamShareIdPrefix,
  type BotShareAccess,
  type BotTeam,
  type TeamRole
} from '#shared/bots/sharing/bot-share-role'
import { botShareUsable, type BotAccountShare } from '#shared/bots/sharing/bot-team-shares'
import { botViewOnlyFor } from '#shared/bots/sharing/bot-view-only-shares'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'

const TeamsFile = lazyZodSchema(() =>
  z.object({ v: z.literal(1), teams: z.record(z.string(), BotTeamSchema) })
)

type SharedBots = readonly Pick<Bot, 'id' | 'shares' | 'viewOnlyShares'>[]
type Person = { botId: string; accountId: string }
/** `isOpen`: this attempt itself still waits, not a newer one that took its place. `id`: for one a
 *  repeated start answers again, so it is kept once. */
type SignIn = { id?: string; isOpen: () => boolean; end: () => unknown }

/** Without a read of the team for this long, the people who have the bot through it wait. */
export const TEAM_UNREAD_PAUSE_MS = 60 * 60 * 1000
const READ_AGAIN_MS = 60 * 1000

function withChanges(
  teams: ReadonlyMap<string, BotTeam>,
  changes: ReadonlyMap<string, BotTeam | null>
): ReadonlyMap<string, BotTeam> {
  const next = new Map(teams)
  for (const [botId, team] of changes) {
    if (team) {
      next.set(botId, team)
    } else {
      next.delete(botId)
    }
  }
  return next
}

export class BotShareRoles {
  private loaded: ReadonlyMap<string, BotTeam> | null = null
  /** The file is there but can't be read: nobody is known to be more than a Member. */
  private unreadable = false
  private readAgainAt = 0
  private writing: Promise<void> = Promise.resolve()
  private readonly accessListeners = new Set<(people: readonly Person[]) => void>()
  private signIns: (SignIn & { person: Person })[] = []

  constructor(
    private readonly deps: {
      /** Resolved on first use: the profile folder is not known when the runtime is built. */
      file: () => string
      bots: () => SharedBots
      now?: () => number
      /** After people or roles changed: the shared bots read differently. */
      changed: () => void
    }
  ) {}

  /** The one decision: what this person may do with this bot, now. */
  accessOf(person: Person): BotShareAccess {
    return this.standingOf(person).access
  }

  /** Absent when they have the bot by hand alone. */
  roleOf(person: Person): TeamRole | undefined {
    return this.standingOf(person).role
  }

  /** `roleOf` as the team was last read; absent while that can't be read, when nobody's is certain. */
  teamRoleNow(person: Person): TeamRole | undefined {
    return this.teamOf(person.botId) ? this.roleOf(person) : undefined
  }

  /** Who a Member is sent to: the bot's owner, then the team's owners and admins, by name: an unnamed
   *  one's email never goes into a bot's words. */
  adminNames(botId: string, ownerName: string | null): string[] {
    const names = (this.teamOf(botId)?.people ?? []).flatMap(({ name, role }) =>
      role === 'member' ? [] : name?.trim() || []
    )
    return [...new Set([...(ownerName ? [ownerName] : []), ...names])]
  }

  teamOf(botId: string): BotTeam | undefined {
    return this.teams().get(botId)
  }

  /** The people who have the bot through the team alone wait for its next good read. */
  isPaused(botId: string): boolean {
    const team = this.teamOf(botId)
    const now = this.now()
    // Either way: a read from the future is as unsure as an old one.
    return (
      team !== undefined &&
      (team.notOnItSince !== undefined || Math.abs(now - team.readAt) > TEAM_UNREAD_PAUSE_MS)
    )
  }

  /** Turns "Everyone on the team" on for bots, updates it, or with null turns it off. A switch counts
   *  once it is on the disk; a newer list of the same team counts whatever the disk does. */
  async saveTeams(changes: ReadonlyMap<string, BotTeam | null>): Promise<void> {
    // Decided in its turn: what it changes is known only once the saves before it have ended.
    const write = this.writing.then(async () => {
      const teams = this.teams()
      if (this.unreadable) {
        throw new Error(`Cannot read ${this.deps.file()}; refusing to overwrite it.`)
      }
      // A bot deleted meanwhile stays without a team, and one that has none needs no write.
      const bots = new Set(this.deps.bots().map((bot) => bot.id))
      const real = [...changes].filter(([id, team]) => (team ? bots.has(id) : teams.has(id)))
      if (real.length === 0) {
        return
      }
      const isNewer = ([id, team]: (typeof real)[number]) => team?.key === teams.get(id)?.key
      const newer = new Map(real.filter(isNewer))
      const switched = new Map(real.filter((change) => !isNewer(change)))
      this.count(newer)
      const next = withChanges(this.teams(), switched)
      const contents = JSON.stringify({ v: 1, teams: Object.fromEntries(next) }, null, 2)
      await writeSecureFileAsync(this.deps.file(), contents, {
        durable: true,
        // In place, even if the folder's sync then fails: a restart reads it.
        onPublished: () => this.count(switched)
      })
    })
    this.writing = write.catch(() => {})
    await write
  }

  /** Time alone pauses people: this closes what they still have open. */
  endPaused(): void {
    const people = [...this.teams().keys()].flatMap((botId) => this.peopleOf(botId))
    this.endWhatTheyHaveOpen(people.filter((person) => this.accessOf(person) === 'paused'))
  }

  /** Told whose access changed, so what they have open starts again with the new one. */
  onAccessChanged(listener: (people: readonly Person[]) => void): () => void {
    this.accessListeners.add(listener)
    return () => this.accessListeners.delete(listener)
  }

  /** Ends a connector sign-in this person started, once they may no longer change the bot. */
  endWithAccess(person: Person, signIn: SignIn): void {
    const others = this.signIns.filter(({ id, isOpen }) => (!id || id !== signIn.id) && isOpen())
    this.signIns = [...others, { ...signIn, person }]
    this.endSignIns()
  }

  /** Ends the sign-ins of everyone who lost full access, by a role or by losing the share. */
  endSignIns(): void {
    const lost = this.signIns.filter(({ person }) => this.accessOf(person) !== 'full')
    if (lost.length === 0) {
      return
    }
    this.signIns = this.signIns.filter((entry) => !lost.includes(entry))
    this.end(lost)
  }

  private end(signIns: readonly SignIn[]): void {
    for (const { isOpen, end } of signIns) {
      // One may throw; the others still end.
      void Promise.resolve()
        .then(() => (isOpen() ? end() : undefined))
        .catch((error: unknown) => console.warn('[bots] a sign-in did not end', error))
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private count(changes: ReadonlyMap<string, BotTeam | null>): void {
    this.reread([...changes.keys()], () => {
      this.loaded = withChanges(this.teams(), changes)
    })
  }

  /** Ends and refreshes what `change` makes different for these bots; most reads of a team, nothing. */
  private reread(botIds: readonly string[], change: () => void): void {
    const people = botIds.flatMap((botId) => this.peopleOf(botId))
    const read = () => ({
      access: people.map((person) => this.accessOf(person)),
      teams: botIds.map((id) => [this.isPaused(id), this.teamOf(id)?.people])
    })
    const before = read()
    change()
    const after = read()
    this.endWhatTheyHaveOpen(people.filter((_, at) => after.access[at] !== before.access[at]))
    if (!isDeepStrictEqual(after, before)) {
      this.deps.changed()
    }
  }

  private endWhatTheyHaveOpen(people: readonly Person[]): void {
    if (people.length > 0) {
      this.endSignIns()
      this.accessListeners.forEach((listener) => listener(people))
    }
  }

  private peopleOf(botId: string): Person[] {
    const shares = this.deps.bots().find((bot) => bot.id === botId)?.shares ?? []
    return shares.flatMap((share) =>
      share.kind === 'account' ? [{ botId, accountId: share.accountId }] : []
    )
  }

  private standingOf(person: Person): { access: BotShareAccess; role?: TeamRole } {
    const share = this.shareOf(person)
    if (!share) {
      // A team's list or role never makes it more.
      const bot = this.deps.bots().find((entry) => entry.id === person.botId)
      return { access: botViewOnlyFor(bot, person.accountId) ? 'view' : 'none' }
    }
    const team = this.teamOf(person.botId)
    const throughTeam = isTeamShareId(share.shareId)
    if (this.unreadable) {
      return { access: throughTeam ? 'paused' : 'member', role: 'member' }
    }
    // A share of an earlier time the team had this bot gives nothing.
    const role =
      team && (!throughTeam || share.shareId.startsWith(teamShareIdPrefix(team.key)))
        ? team.people.find(({ accountId }) => accountId === person.accountId)?.role
        : undefined
    if (throughTeam && (!role || this.isPaused(person.botId))) {
      return role ? { access: 'paused', role } : { access: 'none' }
    }
    return { access: role === 'member' ? 'member' : 'full', role }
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

  private teams(): ReadonlyMap<string, BotTeam> {
    this.loaded ??= this.read()
    if (this.unreadable && this.now() >= this.readAgainAt) {
      this.readAgainAt = this.now() + READ_AGAIN_MS
      const botIds = this.deps.bots().map((bot) => bot.id)
      this.reread(botIds, () => {
        this.loaded = this.read()
      })
    }
    return this.loaded
  }

  private read(): Map<string, BotTeam> {
    try {
      const { teams } = TeamsFile.parse(JSON.parse(readFileSync(this.deps.file(), 'utf8')))
      this.unreadable = false
      return new Map(Object.entries(teams))
    } catch (error) {
      if (!isFileMissing(error)) {
        this.unreadable = true
        this.readAgainAt = this.now() + READ_AGAIN_MS
        console.error('[bots] could not read who may change shared bots; nobody else can:', error)
      } else {
        this.unreadable = false
      }
      return new Map()
    }
  }
}
