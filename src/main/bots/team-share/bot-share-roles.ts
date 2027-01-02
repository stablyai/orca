// What each person a bot is shared with may do with it, asked by everything that has to know: the level
// saved on their share, or what their team gives them. The teams are in a file of their own: an older Orca drops
// fields it doesn't know when it saves a bot.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import {
  BotTeamSchema,
  botShareOwnLevel,
  teamShareIdPrefix,
  type BotShareAccess,
  type BotTeam,
  type TeamRole
} from '#shared/bots/sharing/bot-share-role'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import {
  botShareJoined,
  botShareUsable,
  type BotAccountShare,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'
import { nameForBot } from './name-for-bot'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'

const TeamsFile = lazyZodSchema(() =>
  z.object({ v: z.literal(1), teams: z.record(z.string(), BotTeamSchema) })
)

type SharedBots = readonly Pick<Bot, 'id' | 'shares'>[]
type Person = { botId: string; accountId: string }
/** `isOpen`: this attempt itself still waits, not a newer one that took its place. `id`: for one a
 *  repeated start answers again, so it is kept once. `ownerConnects`: of an app `onlyOwnerConnects` is
 *  about. */
type SignIn = { id?: string; isOpen: () => boolean; end: () => unknown; ownerConnects?: true }

/** Without a read of the team for this long, the people who have the bot through it wait. */
export const TEAM_UNREAD_PAUSE_MS = 60 * 60 * 1000
const READ_AGAIN_MS = 60 * 1000
/** "Not on that team" ends the sharing only when it still stands after this long. */
export const NOT_ON_TEAM_ENDS_MS = 60 * 60 * 1000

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

const shareStands = (share: BotShare): boolean => share.kind === 'invite' || botShareUsable(share)

const ownLevels = (shares: Bot['shares']) =>
  new Map(
    (shares ?? []).flatMap((share) =>
      share.kind === 'account' ? [[share.accountId, botShareOwnLevel(share)] as const] : []
    )
  )

type TeamChanges = ReadonlyMap<string, BotTeam | null>

export class BotShareRoles {
  private loaded: ReadonlyMap<string, BotTeam> | null = null
  /** The file is there but can't be read: whoever has a bot through a team waits. */
  private unreadable = false
  private readAgainAt = 0
  private writing: Promise<void> = Promise.resolve()
  private readonly accessListeners = new Set<(people: readonly Person[]) => void>()
  private pausedSeen = ''
  private signIns: (SignIn & { person: Person })[] = []
  /** By bot, the Members who lost it since Orca started: a turn of theirs may still run. */
  private readonly lostMembers = new Map<string, Set<string>>()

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
    return this.standingOf(person).access
  }

  /** Absent without the bot and, until the levels are released, for one who has it by hand. */
  roleOf(person: Person): TeamRole | undefined {
    return this.standingOf(person).role
  }

  /** Whether a bot may have Members, so that who writes to it matters: it has a team, or somebody has it
   *  as a Member. On any other bot nobody is held to anything. */
  hasMembers(botId: string): boolean {
    return this.teamOf(botId) !== undefined || this.someMember(botId)
  }

  /** Whether anybody is a Member of it now, or is invited as one. */
  someMember(botId: string): boolean {
    const { people = [] } = this.teamOf(botId) ?? {}
    return (
      people.some(({ role }) => role === 'member' || isBotLevelsReleased()) ||
      this.sharesOf(botId).some((share) => share.level === 'member' && shareStands(share))
    )
  }

  /** The same, where not known counts as having them, and a Member who lost the bot still does. */
  mayHaveMembers(botId: string): boolean {
    return !this.readable() || this.hasMembers(botId) || this.lostMembers.has(botId)
  }

  /** Whether a message keeps that somebody it is shared with wrote it, so it can be held back once they
   *  lose the bot: also before its first Member, who may be that person. */
  marksAuthors(botId: string): boolean {
    return isBotLevelsReleased() || this.mayHaveMembers(botId)
  }

  /** Whether a known person may not change a bot that may have Members: a Member, and anybody without the
   *  bot now. For any other bot, only who was its Member, and somebody whose team can't be read. */
  mayOnlyUse(person: Person): boolean {
    const access = this.accessOf(person)
    const { botId, accountId } = person
    return (
      access !== 'full' &&
      (access !== 'none' ||
        this.hasMembers(botId) ||
        this.lostMembers.get(botId)?.has(accountId) === true)
    )
  }

  /** `roleOf` where it is certain: absent for who has the bot through a team that can't be read. */
  roleNow(person: Person): TeamRole | undefined {
    const { access, role } = this.standingOf(person)
    return access === 'paused' && this.unreadable ? undefined : role
  }

  /** Whether they decide what Members ask for. Until the levels are released that is the team's owners and
   *  admins, as it was last read, and not who has the bot by hand alone. */
  decides({ botId, accountId }: Person): boolean {
    if (isBotLevelsReleased()) {
      return this.accessOf({ botId, accountId }) === 'full'
    }
    return (
      this.accessOf({ botId, accountId }) === 'full' &&
      !this.isPaused(botId) &&
      this.teamAdmins(botId).some((admin) => admin.accountId === accountId)
    )
  }

  /** Everybody beside the owner who `decides`, by name alone: an email never goes into a bot's words. */
  deciders(botId: string): { name?: string }[] {
    if (!isBotLevelsReleased()) {
      return this.teamAdmins(botId)
    }
    return this.sharesOf(botId).flatMap((share) =>
      share.kind === 'account' &&
      botShareJoined(share) &&
      this.decides({ botId, accountId: share.accountId })
        ? [{ name: share.name }]
        : []
    )
  }

  /** The team's owners and admins beside the bot's owner; not one the owner made a Member. */
  private teamAdmins(botId: string): BotTeam['people'] {
    const { people = [], ownerId } = this.teamOf(botId) ?? {}
    return people.filter(
      ({ role, accountId }) =>
        role !== 'member' &&
        accountId !== ownerId &&
        this.accessOf({ botId, accountId }) !== 'member'
    )
  }

  /** Who a Member is sent to: the bot's owner, then the others who decide. Never by a mail address. */
  adminNames(botId: string, ownerName: string | null): string[] {
    const known = (name: string | null | undefined) =>
      (isBotLevelsReleased() ? nameForBot(name) : name?.trim()) || []
    return [...new Set([ownerName, ...this.deciders(botId).map(({ name }) => name)].flatMap(known))]
  }

  teamOf(botId: string): BotTeam | undefined {
    return this.teams().get(botId)
  }

  /** Whether the bot is a team's. Not known counts as one. */
  onTeam(botId: string): boolean {
    return !this.readable() || this.teamOf(botId) !== undefined
  }

  /** Whether Telegram, Lark and plugin apps are its owner's to set up: on a team, and while the file
   *  can't be read, when any bot may be on one. No longer once the owner picks each Admin. */
  onlyOwnerConnects(botId: string): boolean {
    return !isBotLevelsReleased() && this.onTeam(botId)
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

  /** The team its owner is known to have left, and when the sharing ends for it; absent when its people
   *  wait for anything else. */
  ownerLeft(botId: string): { team: string; endsInMs: number } | undefined {
    const team = this.teamOf(botId)
    const account = this.deps.account?.()
    if (team?.notOnItSince === undefined || (account && account !== team.ownerId)) {
      return undefined
    }
    const endsInMs = Math.max(0, team.notOnItSince + NOT_ON_TEAM_ENDS_MS - this.now())
    return { team: team.teamName, endsInMs }
  }

  /** Turns "Everyone on the team" on for bots, updates it, or with null turns it off. A switch counts
   *  once it is on the disk; a newer list of the same team counts whatever the disk does. What builds
   *  on the saved teams comes as a function, called in its turn. */
  async saveTeams(asked: TeamChanges | (() => TeamChanges)): Promise<void> {
    // Decided in its turn: what it changes is known only once the saves before it have ended.
    const write = this.writing.then(async () => {
      const teams = this.teams()
      if (this.unreadable) {
        throw new Error(`Cannot read ${this.deps.file()}; refusing to overwrite it.`)
      }
      const changes = typeof asked === 'function' ? asked() : asked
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

  /** A share list is about to be saved: a turn of a Member who goes may still run, and stays a Member's. */
  sharesChanging(botId: string, before: Bot['shares'], after: Bot['shares']): void {
    const has = ownLevels(after)
    for (const [accountId, level] of ownLevels(before)) {
      // No level of their own: a Member through the team.
      if (!has.has(accountId) && (level === 'member' || (!level && isBotLevelsReleased()))) {
        const lost = this.lostMembers.get(botId) ?? new Set()
        this.lostMembers.set(botId, lost.add(accountId))
      }
    }
  }

  /** A share list was saved: whoever's own level is another now starts again with it. What they started
   *  before goes on. */
  sharesSaved(botId: string, before: Bot['shares'], after: Bot['shares']): void {
    const had = ownLevels(before)
    const people = [...ownLevels(after)].flatMap(([accountId, level]) =>
      had.has(accountId) && had.get(accountId) !== level ? [{ botId, accountId }] : []
    )
    if (people.length > 0) {
      this.endWhatTheyHaveOpen(people)
    }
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

  /** Ends the sign-ins of everyone who lost full access, by a role or by losing the share, and those that
   *  are the owner's since the bot is on a team. */
  endSignIns(): void {
    const lost = this.signIns.filter(
      ({ person, ownerConnects }) =>
        this.accessOf(person) !== 'full' || (ownerConnects && this.onlyOwnerConnects(person.botId))
    )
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
      teams: botIds.map((id) => [this.isPaused(id), this.teamOf(id)?.people]),
      // `onlyOwnerConnects` goes by it, also for a bot without a team.
      unreadable: this.unreadable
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
    this.endSignIns()
    if (people.length > 0) {
      this.accessListeners.forEach((listener) => listener(people))
    }
  }

  private peopleOf(botId: string): Person[] {
    return this.sharesOf(botId).flatMap((share) =>
      share.kind === 'account' ? [{ botId, accountId: share.accountId }] : []
    )
  }

  private standingOf(person: Person): { access: BotShareAccess; role?: TeamRole } {
    const share = this.shareOf(person)
    if (!share) {
      return { access: 'none' }
    }
    const released = isBotLevelsReleased()
    // Their own level counts whatever the team says of them: a team gives, and never takes away.
    const own = botShareOwnLevel(share)
    if (own) {
      return own === 'admin'
        ? { access: 'full', ...(released ? { role: own } : {}) }
        : { access: 'member', role: own }
    }
    const team = this.teamOf(person.botId)
    if (this.unreadable) {
      return { access: 'paused', role: 'member' }
    }
    // A share of an earlier time the team had this bot gives nothing.
    const onIt =
      team && share.shareId.startsWith(teamShareIdPrefix(team.key))
        ? team.people.find(({ accountId }) => accountId === person.accountId)
        : undefined
    const role = onIt && (released ? 'member' : onIt.role)
    if (!role || this.isPaused(person.botId)) {
      return role ? { access: 'paused', role } : { access: 'none' }
    }
    return { access: role === 'member' ? 'member' : 'full', role }
  }

  private shareOf({ botId, accountId }: Person): BotAccountShare | undefined {
    return this.sharesOf(botId).find(
      (share): share is BotAccountShare =>
        share.kind === 'account' && share.accountId === accountId && botShareUsable(share)
    )
  }

  private sharesOf(botId: string): readonly BotShare[] {
    return this.deps.bots().find((bot) => bot.id === botId)?.shares ?? []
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
        console.error('[bots] could not read who has shared bots through a team; they wait:', error)
      } else {
        this.unreadable = false
      }
      return new Map()
    }
  }
}
