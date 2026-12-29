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
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'

const TeamsFile = lazyZodSchema(() =>
  z.object({ v: z.literal(1), teams: z.record(z.string(), BotTeamSchema) })
)

type SharedBots = readonly Pick<Bot, 'id' | 'shares'>[]
type Person = { botId: string; accountId: string }

const samePerson = (a: Person, b: Person) => a.botId === b.botId && a.accountId === b.accountId
// A finished sign-in is never taken off: past this many of one person, the oldest ends.
const MAX_SIGN_INS = 20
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
  private pausedSeen = ''
  private signIns: { person: Person; end: () => unknown }[] = []

  constructor(
    private readonly deps: {
      /** Resolved on first use: the profile folder is not known when the runtime is built. */
      file: () => string
      bots: () => SharedBots
      now?: () => number
      /** Who is signed in here; null for nobody, when nothing is shared at all. */
      account?: () => string | null
      /** After people or roles changed: the shared bots read differently. */
      changed: () => void
    }
  ) {}

  /** The one decision: what this person may do with this bot, now. */
  accessOf(person: Person): BotShareAccess {
    const share = this.shareOf(person)
    if (!share) {
      return 'none'
    }
    const role = this.teamRoleOf(person.botId, share)
    if (isTeamShareId(share.shareId)) {
      if (this.unreadable || (role && this.isPaused(person.botId))) {
        return 'paused'
      }
      if (!role) {
        return 'none'
      }
    }
    return role === 'member' || this.unreadable ? 'member' : 'full'
  }

  /** The person's role in the team; absent when they have the bot by hand alone. */
  roleOf(person: Person): TeamRole | undefined {
    const share = this.shareOf(person)
    const role = share && this.teamRoleOf(person.botId, share)
    return this.unreadable ? 'member' : role
  }

  /** Who a Member is sent to: the bot's owner, then the team's owners and admins, by name: an unnamed
   *  one's email never goes into a bot's words. */
  adminNames(botId: string, ownerName: string | null): string[] {
    const names = (this.teamOf(botId)?.people ?? []).flatMap(({ name, role }) =>
      role === 'member' ? [] : name?.trim() || []
    )
    return [...new Set([...(ownerName ? [ownerName] : []), ...names])]
  }

  /** The team everyone on has this bot; absent while that is off. */
  teamOf(botId: string): BotTeam | undefined {
    return this.teams().get(botId)
  }

  /** False while the file can't be read: whether a share still has its team is not known. */
  readable(): boolean {
    this.teams()
    return !this.unreadable
  }

  /** The team the bot is offered to now: nobody new gets it while its people wait. */
  offeringTeam(botId: string): BotTeam | undefined {
    return this.isPaused(botId) ? undefined : this.teamOf(botId)
  }

  /** The people who have the bot through the team alone wait for its next good read, and for its owner
   *  to be the one signed in here. */
  isPaused(botId: string): boolean {
    const team = this.teamOf(botId)
    const now = this.now()
    const account = this.deps.account?.()
    // Either way: a read from the future is as unsure as an old one.
    return (
      team !== undefined &&
      ((account && account !== team.ownerId) ||
        team.notOnItSince !== undefined ||
        Math.abs(now - team.readAt) > TEAM_UNREAD_PAUSE_MS)
    )
  }

  /** Turns "Everyone on the team" on for bots, updates it, or with null turns it off. A switch counts
   *  once it is on the disk; a newer list counts at once, whatever the disk does. */
  async saveTeams(changes: ReadonlyMap<string, BotTeam | null>): Promise<void> {
    const teams = this.teams()
    if (this.unreadable) {
      throw new Error(`Cannot read ${this.deps.file()}; refusing to overwrite it.`)
    }
    const switched = new Map([...changes].filter(([id, team]) => !team || !teams.has(id)))
    const newer = new Map([...changes].filter(([id]) => !switched.has(id)))
    this.count(newer)
    const write = this.writing.then(async () => {
      const saved = { v: 1, teams: Object.fromEntries(withChanges(this.teams(), switched)) }
      await writeSecureFileAsync(this.deps.file(), JSON.stringify(saved, null, 2), {
        durable: true
      })
      this.count(switched)
    })
    this.writing = write.catch(() => {})
    await write
  }

  /** Time, or another sign-in, pauses people by itself: this closes what they still have open. */
  endPaused(): void {
    const paused = [...this.teams().keys()].filter((botId) => this.isPaused(botId)).join()
    if (paused !== this.pausedSeen) {
      this.pausedSeen = paused
      this.deps.changed()
    }
    const people = [...this.teams().keys()].flatMap((botId) => this.peopleOf(botId))
    this.endWhatTheyHaveOpen(people.filter((person) => this.accessOf(person) === 'paused'))
  }

  /** Told whose access changed, so what they have open starts again with the new one. */
  onAccessChanged(listener: (people: readonly Person[]) => void): () => void {
    this.accessListeners.add(listener)
    return () => this.accessListeners.delete(listener)
  }

  /** `end` stops a connector sign-in this person started, once they may no longer change the bot. */
  endWithAccess(person: Person, end: () => unknown): void {
    const theirs = this.signIns.filter((entry) => samePerson(entry.person, person))
    const oldest = theirs.length >= MAX_SIGN_INS ? theirs[0] : undefined
    this.signIns = [...this.signIns.filter((entry) => entry !== oldest), { person, end }]
    if (oldest) {
      this.end([oldest])
    }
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

  private end(signIns: readonly { end: () => unknown }[]): void {
    for (const { end } of signIns) {
      // One already finished or gone may throw; the others still end.
      void Promise.resolve()
        .then(end)
        .catch((error: unknown) => console.warn('[bots] a sign-in did not end', error))
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private count(changes: ReadonlyMap<string, BotTeam | null>): void {
    const reads = () =>
      [...changes.keys()].map((id) => [this.isPaused(id), this.teamOf(id)?.people])
    const readBefore = reads()
    const people = [...changes.keys()].flatMap((botId) => this.peopleOf(botId))
    const before = people.map((person) => this.accessOf(person))
    this.loaded = withChanges(this.teams(), changes)
    this.endWhatTheyHaveOpen(people.filter((person, at) => this.accessOf(person) !== before[at]))
    // Most reads of a team find it as it was.
    if (!isDeepStrictEqual(reads(), readBefore)) {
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

  /** None for a share of an earlier time the team had this bot. */
  private teamRoleOf(botId: string, share: BotAccountShare): TeamRole | undefined {
    const team = this.teamOf(botId)
    if (
      !team ||
      (isTeamShareId(share.shareId) && !share.shareId.startsWith(teamShareIdPrefix(team.key)))
    ) {
      return undefined
    }
    return team.people.find((person) => person.accountId === share.accountId)?.role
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
    if (!this.loaded || (this.unreadable && this.now() >= this.readAgainAt)) {
      this.loaded = this.read()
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
