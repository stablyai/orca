// "Everyone on the team": the owner's switch, and the regular read of the team behind it. What a person
// may do is worked out from the saved list on every call (BotShareRoles); this keeps that list new.
import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import { isTeamShareId, teamShareIdPrefix, type BotTeam } from '#shared/bots/sharing/bot-share-role'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import type { BotController } from '../core/bot-controller'
import type { TeamLists } from './team-list-read'
import { offeredTeamShares, teamInOrder } from './team-offers'

export const TEAM_READ_EVERY_MS = 5 * 60 * 1000
/** "Not on that team" ends the sharing only when it still stands after this long. */
export const NOT_ON_TEAM_ENDS_MS = 60 * 60 * 1000
const PAUSED_CLOSES_EVERY_MS = 60 * 1000

/** Which team the owner saw when they pressed the switch. */
type SeenTeam = Pick<BotTeam, 'orgId' | 'ownerId'>

export type BotTeamEveryoneDeps = {
  records: Pick<BotController, 'list' | 'update' | 'shareRoles'>
  /** The signed-in account and the team active in its Orca; null signed out or on no team. */
  activeTeam: () => (SeenTeam & Pick<BotTeam, 'teamName'>) | null
  lists: Pick<TeamLists, 'read' | 'known'>
  /** Ends one share as the owner's Remove does. */
  endShare: (botId: string, shareId: string) => Promise<unknown>
  sharingOn: () => boolean
}

type SharePerson = { botId: string; shareId: string; accountId: string }

export class BotTeamEveryone {
  private tail: Promise<unknown> = Promise.resolve()
  private syncing: Promise<void> | null = null
  private timers: ReturnType<typeof setInterval>[] = []

  constructor(private readonly deps: BotTeamEveryoneDeps) {}

  start(): void {
    const sync = () => void this.sync().catch(warn)
    // Calls are refused at the hour by themselves; this closes what is still open.
    const close = () => this.deps.records.shareRoles.endPaused()
    this.timers = [
      setInterval(sync, TEAM_READ_EVERY_MS),
      setInterval(close, PAUSED_CLOSES_EVERY_MS)
    ]
    this.timers.forEach((timer) => timer.unref?.())
    sync()
  }

  stop(): void {
    this.timers.splice(0).forEach(clearInterval)
  }

  /** The row as last known; with `refresh`, after a read of the team. Null when there is no team. */
  async view(botId: string, refresh: boolean): Promise<BotTeamEveryoneView | null> {
    const { shareRoles } = this.deps.records
    if (refresh && shareRoles.teamOf(botId)) {
      await this.sync()
    }
    const on = shareRoles.teamOf(botId)
    const team = on ?? this.deps.activeTeam()
    if (!team) {
      return null
    }
    const { orgId, ownerId, teamName } = team
    const read = on
      ? undefined
      : refresh
        ? await this.deps.lists.read(orgId, ownerId)
        : this.deps.lists.known(orgId, ownerId)
    if (read?.kind === 'not-on-it') {
      return null
    }
    const shares = this.bot(botId).shares ?? []
    const people = on?.people ?? (read?.kind === 'team' ? read.people : null)
    const leftOut = people && offeredTeamShares(shares, { ...NO_ENTRY, ...team, people }).leftOut
    return {
      orgId,
      ownerId,
      teamName,
      on: on !== undefined,
      leftOut,
      paused: on !== undefined && shareRoles.isPaused(botId),
      teamShareIds: shares
        .filter((share) => isTeamShareId(share.shareId) && !('declinedAt' in share))
        .map((share) => share.shareId),
      memberShareIds: shares.flatMap((share) =>
        share.kind === 'account' &&
        !isTeamShareId(share.shareId) &&
        shareRoles.roleOf({ botId, accountId: share.accountId }) === 'member'
          ? [share.shareId]
          : []
      )
    }
  }

  /** On, for the team the owner saw; off, for whichever has it. Happened once this returns. */
  set(botId: string, seen: SeenTeam | null): Promise<void> {
    return this.serialize(async () => {
      const { shareRoles } = this.deps.records
      if (seen && !shareRoles.teamOf(botId)) {
        const read = await this.deps.lists.read(seen.orgId, seen.ownerId)
        const active = this.deps.activeTeam()
        if (active?.orgId !== seen.orgId || active.ownerId !== seen.ownerId) {
          throw new Error('Your team changed. Look again and try once more.')
        }
        if (read.kind !== 'team') {
          throw new Error('Couldn’t read who is on the team. Try again.')
        }
        const people = teamInOrder([], read.people)
        const team: BotTeam = { ...active, key: randomUUID(), readAt: read.at, people }
        if (offeredTeamShares(this.bot(botId).shares ?? [], team).leftOut > 0) {
          throw new Error(`${active.teamName} has too many people.`)
        }
        await shareRoles.saveTeams(new Map([[botId, team]]))
      } else if (!seen) {
        await shareRoles.saveTeams(new Map([[botId, null]]))
        await this.dropLeftovers(this.bot(botId))
      }
    })
  }

  /** Reads the teams and saves them once; a second ask while one runs waits for that one. */
  sync(): Promise<void> {
    this.syncing ??= this.serialize(() => this.syncNow()).finally(() => {
      this.syncing = null
    })
    return this.syncing
  }

  private async syncNow(): Promise<void> {
    const { shareRoles } = this.deps.records
    // Off, sharing keeps everything as it is stored.
    if (!this.deps.sharingOn()) {
      return
    }
    const changes = new Map<string, BotTeam | null>()
    for (const { id } of this.deps.records.list()) {
      const team = shareRoles.teamOf(id)
      const read = team && (await this.deps.lists.read(team.orgId, team.ownerId))
      if (team && read?.kind === 'team') {
        const { notOnItSince: _since, ...rest } = team
        changes.set(id, { ...rest, readAt: read.at, people: teamInOrder(team.people, read.people) })
      } else if (team && read?.kind === 'not-on-it') {
        const since = team.notOnItSince ?? read.at
        const ends = read.at - since >= NOT_ON_TEAM_ENDS_MS
        changes.set(id, ends ? null : { ...team, notOnItSince: since })
      }
    }
    if (changes.size > 0) {
      await shareRoles.saveTeams(changes)
    }
    for (const bot of this.deps.records.list()) {
      await this.dropLeftovers(bot)
    }
  }

  /** Whether the share is one this person of the team would get by answering. */
  offers({ botId, shareId, accountId }: SharePerson): boolean {
    return (
      this.offerOf(
        this.deps.records.list().find((bot) => bot.id === botId),
        shareId,
        accountId
      ) !== undefined
    )
  }

  /** The person answers: from now on the share is theirs, as one made by hand is. */
  async answered({ botId, shareId, accountId }: SharePerson): Promise<void> {
    if (this.offers({ botId, shareId, accountId })) {
      await this.deps.records.update(botId, (saved) => {
        const offer = this.offerOf({ ...saved, id: botId }, shareId, accountId)
        return offer ? { shares: [...(saved.shares ?? []), offer] } : null
      })
    }
  }

  private offerOf(bot: Pick<Bot, 'id' | 'shares'> | undefined, shareId: string, accountId: string) {
    const team = bot && this.deps.records.shareRoles.teamOf(bot.id)
    return (
      team &&
      offeredTeamShares(bot.shares ?? [], team).offered.find(
        (offer) => offer.shareId === shareId && offer.accountId === accountId
      )
    )
  }

  /** Ends the shares a team gave that it gives no more: they give nothing already, so one that fails
   *  or is cut short is ended by the next read. */
  private async dropLeftovers(bot: Bot): Promise<void> {
    const { shareRoles } = this.deps.records
    if (!shareRoles.readable()) {
      return
    }
    const team = shareRoles.teamOf(bot.id)
    for (const share of bot.shares ?? []) {
      const given =
        share.kind === 'account' &&
        team?.people.some(({ accountId }) => accountId === share.accountId) &&
        share.shareId.startsWith(teamShareIdPrefix(team.key))
      if (isTeamShareId(share.shareId) && !given) {
        await this.deps.endShare(bot.id, share.shareId).catch(warn)
      }
    }
  }

  private bot(botId: string): Bot {
    const bot = this.deps.records.list().find((entry) => entry.id === botId)
    if (!bot) {
      throw new Error('That bot is gone.')
    }
    return bot
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work)
    this.tail = run.catch(() => {})
    return run
  }
}

const NO_ENTRY = { key: '', readAt: 0 }

function warn(error: unknown): void {
  console.warn('[bots] could not keep a bot’s team in step', error)
}
