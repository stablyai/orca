// "Everyone on the team": the owner's switch, and the regular read of the team behind it. What a person
// may do is worked out from the saved list on every call (BotShareRoles); this keeps that list new.
import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import {
  botShareOwnLevel,
  teamShareIdPrefix,
  type BotTeam
} from '#shared/bots/sharing/bot-share-role'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import type { BotController } from '../core/bot-controller'
import { NOT_ON_TEAM_ENDS_MS } from './bot-share-roles'
import { TeamLists, type SeenTeam, type TeamListRead } from './team-list-read'
import { offeredTeamShares, teamInOrder } from './team-offers'

/** How often a team is read while a bot is shared with it: about 12 times an hour, windows aside. */
const READ_EVERY_MS = 5 * 60 * 1000
/** Windows opened one after another share a read this new. */
const WINDOW_GAP_MS = 60 * 1000
const TICK_MS = 60 * 1000

export type BotTeamEveryoneDeps = {
  records: Pick<BotController, 'list' | 'update' | 'shareRoles'>
  /** The signed-in account and the team active in its Orca; null signed out or on no team. */
  activeTeam: () => (SeenTeam & Pick<BotTeam, 'teamName'>) | null
  /** Ends one share as the owner's Remove does. */
  endShare: (botId: string, shareId: string) => Promise<unknown>
  sharingOn: () => boolean
} & Pick<ConstructorParameters<typeof TeamLists>[0], 'ask' | 'account'>

type SharePerson = { botId: string; shareId: string; accountId: string }

const sameTeam = (a: SeenTeam, b: SeenTeam | null | undefined) =>
  a.orgId === b?.orgId && a.ownerId === b.ownerId

export class BotTeamEveryone {
  private tail: Promise<unknown> = Promise.resolve()
  private syncing: Promise<void> | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly lists: TeamLists

  constructor(private readonly deps: BotTeamEveryoneDeps) {
    const { ask, account } = deps
    this.lists = new TeamLists({ ask, account, apply: (team, read) => this.apply(team, read) })
  }

  start(): void {
    const sync = () => void this.sync().catch(warn)
    this.timer = setInterval(() => {
      // Calls are refused at the hour by themselves; this closes what is still open.
      this.deps.records.shareRoles.endPaused()
      sync()
    }, TICK_MS)
    this.timer.unref?.()
    sync()
  }

  stop(): void {
    clearInterval(this.timer)
  }

  /** The row as last known; with `refresh`, after a read of the team. Null when there is no team, or it
   *  is off and the team is not known to have a plan. */
  async view(botId: string, refresh: boolean): Promise<BotTeamEveryoneView | null> {
    const { shareRoles } = this.deps.records
    const teamNow = () => shareRoles.teamOf(botId) ?? this.deps.activeTeam()
    const asked = teamNow()
    if (refresh && asked) {
      await this.lists.read(asked, WINDOW_GAP_MS)
    }
    const on = shareRoles.teamOf(botId)
    const team = teamNow()
    const read = team && this.lists.known(team)
    if (!team || (!on && shareRoles.readable() && read?.kind !== 'team')) {
      return null
    }
    const { orgId, ownerId, teamName } = team
    const shares = this.bot(botId).shares ?? []
    const people = on?.people ?? (read?.kind === 'team' ? read.people : null)
    const leftOut = people && offeredTeamShares(shares, { ...NO_ENTRY, ...team, people }).leftOut
    const readable = shareRoles.readable()
    const offering = shareRoles.offeringTeam(botId)?.people
    return {
      orgId,
      ownerId,
      teamName,
      on: on !== undefined,
      readable,
      peopleCount: people ? people.length : null,
      leftOut,
      paused: on !== undefined && shareRoles.isPaused(botId),
      roles: Object.fromEntries(
        shares.flatMap((share) => {
          const person = on?.people.find(
            ({ accountId }) => share.kind === 'account' && accountId === share.accountId
          )
          return person ? [[share.shareId, person.role]] : []
        })
      ),
      askAgain: shares.flatMap((share) =>
        share.kind === 'account' &&
        share.declinedAt !== undefined &&
        !botShareOwnLevel(share) &&
        offering?.some(({ accountId }) => accountId === share.accountId)
          ? [share.shareId]
          : []
      )
    }
  }

  /** On or off, for the team the owner saw. Happened once this returns. */
  set(botId: string, seen: SeenTeam, on: boolean): Promise<void> {
    return this.serialize(async () => {
      const { shareRoles } = this.deps.records
      const current = shareRoles.teamOf(botId)
      if (!shareRoles.readable()) {
        throw new Error('Orca can’t read who has this bot right now.')
      }
      if (current && !sameTeam(seen, current)) {
        throw new Error(TEAM_CHANGED)
      }
      if (!on) {
        await shareRoles.saveTeams(new Map([[botId, null]]))
        await this.dropLeftovers(this.bot(botId))
      } else if (!current) {
        const read = await this.lists.read(seen, this.lists.known(seen) ? WINDOW_GAP_MS : 0)
        const active = this.deps.activeTeam()
        if (!active || !sameTeam(seen, active)) {
          throw new Error(TEAM_CHANGED)
        }
        if (read?.kind !== 'team') {
          throw new Error('Couldn’t read who is on the team. Try again.')
        }
        const people = teamInOrder([], read.people)
        const team: BotTeam = {
          ...active,
          key: randomUUID(),
          levels: true,
          readAt: read.at,
          people
        }
        if (offeredTeamShares(this.bot(botId).shares ?? [], team).leftOut > 0) {
          throw new Error(`${active.teamName} has too many people.`)
        }
        await shareRoles.saveTeams(new Map([[botId, team]]))
      }
    })
  }

  /** Reads the teams whose list is due, and ends what a team gives no more. */
  sync(): Promise<void> {
    this.syncing ??= this.syncNow().finally(() => {
      this.syncing = null
    })
    return this.syncing
  }

  private async syncNow(): Promise<void> {
    const { records } = this.deps
    await this.markFullAccess()
    // Off, sharing keeps everything as it is stored.
    if (!this.deps.sharingOn()) {
      return
    }
    const teams = records.list().flatMap(({ id }) => records.shareRoles.teamOf(id) ?? [])
    const due = teams.filter(
      (team, at) =>
        Math.abs(Date.now() - team.readAt) >= READ_EVERY_MS &&
        teams.findIndex((other) => sameTeam(team, other)) === at
    )
    await Promise.all(due.map((team) => this.lists.read(team, READ_EVERY_MS)))
    for (const bot of records.list()) {
      await this.dropLeftovers(bot)
    }
  }

  /** Before a team saved without levels is read again: its roles of then say who had full access. */
  private async markFullAccess(): Promise<void> {
    const { records } = this.deps
    const { shareRoles } = records
    for (const { id, shares = [] } of records.list()) {
      const team = shareRoles.teamOf(id)
      if (!team || team.levels) {
        continue
      }
      const had = new Set(
        shares.flatMap((share) =>
          share.kind === 'account' &&
          !botShareOwnLevel(share) &&
          shareRoles.hadFullAccess({ botId: id, accountId: share.accountId })
            ? [share.shareId]
            : []
        )
      )
      if (had.size > 0) {
        await records.update(id, (saved) => ({
          shares: saved.shares?.map((share) =>
            share.kind === 'account' && had.has(share.shareId)
              ? { ...share, teamGaveFull: true }
              : share
          )
        }))
      }
      await shareRoles.saveTeams(() => {
        const now = shareRoles.teamOf(id)
        return new Map(now?.key === team.key ? [[id, { ...now, levels: true as const }]] : [])
      })
    }
  }

  private async apply(seen: SeenTeam, read: TeamListRead): Promise<void> {
    const { shareRoles } = this.deps.records
    await this.markFullAccess()
    if (shareRoles.readable()) {
      // An Off may still be on its way to the disk; the list must not bring that team back.
      await shareRoles.saveTeams(() => this.changesOf(seen, read))
    }
  }

  private changesOf(seen: SeenTeam, read: TeamListRead): Map<string, BotTeam | null> {
    const { records } = this.deps
    const { shareRoles } = records
    const changes = new Map<string, BotTeam | null>()
    for (const { id } of records.list()) {
      const team = shareRoles.teamOf(id)
      if (!team || !sameTeam(seen, team)) {
        continue
      }
      if (read.kind === 'team') {
        const { notOnItSince: _since, ...rest } = team
        changes.set(id, { ...rest, readAt: read.at, people: teamInOrder(team.people, read.people) })
      } else if (team.notOnItSince === undefined) {
        changes.set(id, { ...team, notOnItSince: read.at })
      } else if (read.at - team.notOnItSince >= NOT_ON_TEAM_ENDS_MS) {
        changes.set(id, null)
      }
    }
    return changes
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
    const team = bot && this.deps.records.shareRoles.offeringTeam(bot.id)
    return (
      team &&
      offeredTeamShares(bot.shares ?? [], team).offered.find(
        (offer) => offer.shareId === shareId && offer.accountId === accountId
      )
    )
  }

  /** Ends the shares a team alone gave that it gives no more: they give nothing already, so one that fails
   *  or is cut short is ended by the next read. */
  private async dropLeftovers(bot: Bot): Promise<void> {
    const { shareRoles } = this.deps.records
    if (!shareRoles.readable()) {
      return
    }
    for (const share of bot.shares ?? []) {
      const team = shareRoles.teamOf(bot.id)
      const given =
        share.kind === 'account' &&
        team?.people.some(({ accountId }) => accountId === share.accountId) &&
        share.shareId.startsWith(teamShareIdPrefix(team.key))
      if (!botShareOwnLevel(share) && !given) {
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

const TEAM_CHANGED = 'Your team changed. Look again and try once more.'
const NO_ENTRY = { key: '', readAt: 0 }

function warn(error: unknown): void {
  console.warn('[bots] could not keep a bot’s team in step', error)
}
