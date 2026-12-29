// "Everyone on the team": keeps each switched-on bot's shares in step with the team's list. Which bots
// are on, for which team and when it was last read is in a file of its own, beside the shares' roles.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'
import type { BotController } from '../core/bot-controller'
import type { TeamListRead } from './team-list-read'
import { planTeamShares, type TeamPerson, type TeamSharePlan } from './team-share-plan'

export const TEAM_READ_EVERY_MS = 5 * 60 * 1000
/** Without a read for this long, the team's people wait for the next one. */
export const TEAM_UNREAD_PAUSE_MS = 60 * 60 * 1000

const SwitchedOn = lazyZodSchema(() =>
  z.object({
    orgId: z.string().min(1),
    teamName: z.string(),
    /** The bot's owner; another account signed in here says nothing about their team. */
    ownerId: z.string().min(1),
    readAt: z.number(),
    leftOut: z.number().catch(0),
    paused: z.boolean().catch(false)
  })
)
type SwitchedOn = z.infer<typeof SwitchedOn>
const SwitchFile = lazyZodSchema(() =>
  z.object({ v: z.literal(1), bots: z.record(z.string(), SwitchedOn) })
)

export type BotTeamEveryoneDeps = {
  file: string
  records: Pick<BotController, 'list' | 'update' | 'shareRoles'>
  /** The signed-in account and the team active in its Orca; null signed out or on no team. */
  activeTeam: () => { orgId: string; teamName: string } | null
  account: () => string | null
  readTeam: (orgId: string) => Promise<TeamListRead>
  /** Ends one share as the owner's Remove does. */
  endShare: (botId: string, shareId: string) => Promise<unknown>
  sharingOn: () => boolean
  now?: () => number
}

type TeamReader = (orgId: string, ownerId: string) => Promise<TeamListRead>

export class BotTeamEveryone {
  private tail: Promise<unknown> = Promise.resolve()
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly now: () => number

  constructor(private readonly deps: BotTeamEveryoneDeps) {
    this.now = deps.now ?? Date.now
  }

  start(): void {
    this.timer = setInterval(() => this.syncSoon(), TEAM_READ_EVERY_MS)
    this.timer.unref?.()
    this.syncSoon()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  syncSoon(): void {
    this.sync().catch((error: unknown) =>
      console.warn('[bots] could not keep the bots’ teams in step', error)
    )
  }

  /** The row as last known; with `refresh`, after a read of the team. Null when there is no team. */
  async view(botId: string, refresh: boolean): Promise<BotTeamEveryoneView | null> {
    if (refresh && this.load()[botId]) {
      await this.serialize(() => this.syncBot(botId, this.reader()))
    }
    const on = this.load()[botId]
    const bot = this.bot(botId)
    if (on) {
      return {
        teamName: on.teamName,
        on: true,
        ...this.teamShares(bot),
        tooMany: false,
        leftOut: on.leftOut,
        paused: on.paused
      }
    }
    const team = this.deps.activeTeam()
    const ownerId = this.deps.account()
    if (!team || !ownerId) {
      return null
    }
    const read = refresh ? await this.reader()(team.orgId, ownerId) : null
    if (read?.kind === 'not-on-it') {
      return null
    }
    return {
      teamName: team.teamName,
      on: false,
      ...this.teamShares(bot),
      tooMany: read?.kind === 'team' && this.plan(bot, read.people, team.orgId).leftOut > 0,
      leftOut: 0,
      paused: false
    }
  }

  async set(botId: string, on: boolean): Promise<void> {
    await this.serialize(async () => {
      const saved = this.load()
      if (on === (saved[botId] !== undefined)) {
        return
      }
      const bot = this.bot(botId)
      if (!on) {
        await this.turnOff(bot)
        return
      }
      const team = this.deps.activeTeam()
      const ownerId = this.deps.account()
      const read = team && ownerId ? await this.reader()(team.orgId, ownerId) : null
      if (!team || !ownerId || read?.kind !== 'team') {
        throw new Error('Couldn’t read who is on the team. Try again.')
      }
      if (this.plan(bot, read.people, team.orgId).leftOut > 0) {
        throw new Error(`${team.teamName} has too many people.`)
      }
      // Saved first: a share from the team with no switch behind it is ended by the next sync.
      const entry = { ...team, ownerId, readAt: this.now(), leftOut: 0, paused: false }
      await this.save({ ...saved, [botId]: entry })
      await this.apply(botId, read.people, team.orgId)
    })
  }

  async sync(): Promise<void> {
    await this.serialize(async () => {
      const reader = this.reader()
      for (const bot of this.deps.records.list()) {
        await this.syncBot(bot.id, reader).catch((error: unknown) =>
          console.warn('[bots] could not keep a bot’s team in step', { botId: bot.id }, error)
        )
      }
      const saved = this.load()
      const bots = new Set(this.deps.records.list().map((bot) => bot.id))
      const kept = Object.fromEntries(Object.entries(saved).filter(([botId]) => bots.has(botId)))
      if (Object.keys(kept).length < Object.keys(saved).length) {
        await this.save(kept)
      }
    })
  }

  private async syncBot(botId: string, readTeam: TeamReader): Promise<void> {
    // Off, sharing keeps everything as it is stored.
    if (!this.deps.sharingOn()) {
      return
    }
    const bot = this.bot(botId)
    const on = this.load()[botId]
    if (!on) {
      await this.endTeamShares(bot)
      return
    }
    const read = await readTeam(on.orgId, on.ownerId)
    if (read.kind === 'not-on-it') {
      await this.turnOff(bot)
      return
    }
    if (read.kind === 'unread') {
      if (this.now() - on.readAt > TEAM_UNREAD_PAUSE_MS) {
        await this.pause(bot)
        await this.saveEntry(botId, { ...on, paused: true })
      }
      return
    }
    const leftOut = await this.apply(botId, read.people, on.orgId)
    const teamName =
      this.deps.activeTeam()?.orgId === on.orgId ? this.deps.activeTeam()!.teamName : on.teamName
    await this.saveEntry(botId, { ...on, teamName, leftOut, readAt: this.now(), paused: false })
  }

  /** Reads each team once, however many bots are shared with it. */
  private reader(): TeamReader {
    const reads = new Map<string, Promise<TeamListRead>>()
    return async (orgId, ownerId) => {
      if (this.deps.account() !== ownerId) {
        return { kind: 'unread' }
      }
      const reading = reads.get(orgId) ?? this.deps.readTeam(orgId)
      reads.set(orgId, reading)
      const read = await reading
      // Another account signed in meanwhile: the answer may be about them.
      if (this.deps.account() !== ownerId) {
        return { kind: 'unread' }
      }
      return read.kind === 'team'
        ? { ...read, people: read.people.filter((person) => person.accountId !== ownerId) }
        : read
    }
  }

  /** Puts the bot's shares in step; answers how many people it has no room for. */
  private async apply(
    botId: string,
    people: readonly TeamPerson[],
    orgId: string
  ): Promise<number> {
    const { records } = this.deps
    await this.endShares(botId, this.plan(this.bot(botId), people, orgId))
    // One new id per person, whichever try saves them.
    const minted = new Map<string, string>()
    for (let tries = 0; tries < 5; tries++) {
      const before = this.bot(botId).shares ?? []
      const plan = this.plan({ shares: before }, people, orgId, minted)
      // Roles first, so nobody has the bot without theirs for a moment.
      if (Object.keys(plan.origins).length > 0) {
        await records.shareRoles.save(plan.origins)
      }
      if (plan.shares === before) {
        return plan.leftOut
      }
      let saved = false
      await records.update(botId, (current) => {
        saved = isDeepStrictEqual(current.shares ?? [], before)
        return saved ? { shares: [...plan.shares] } : null
      })
      if (saved) {
        return plan.leftOut
      }
    }
    throw new Error('The bot’s people keep changing.')
  }

  private async turnOff(bot: Bot): Promise<void> {
    const { [bot.id]: _off, ...rest } = this.load()
    await this.save(rest)
    await this.endTeamShares(bot)
  }

  private async endTeamShares(bot: Bot): Promise<void> {
    await this.endShares(bot.id, this.plan(bot, [], ''))
  }

  private async endShares(
    botId: string,
    { remove, release }: Pick<TeamSharePlan, 'remove' | 'release'>
  ): Promise<void> {
    for (const shareId of remove) {
      await this.deps.endShare(botId, shareId)
    }
    if (remove.length + release.length > 0) {
      await this.deps.records.shareRoles.save(
        Object.fromEntries([...remove, ...release].map((shareId) => [shareId, null]))
      )
    }
  }

  private async pause(bot: Bot): Promise<void> {
    const { shareRoles } = this.deps.records
    const origins = (bot.shares ?? []).flatMap(({ shareId }) => {
      const origin = shareRoles.originOf(shareId)
      return origin && !origin.paused ? [[shareId, { ...origin, paused: true as const }]] : []
    })
    if (origins.length > 0) {
      await shareRoles.save(Object.fromEntries(origins))
    }
  }

  private plan(
    bot: Pick<Bot, 'shares'>,
    people: readonly TeamPerson[],
    orgId: string,
    minted = new Map<string, string>()
  ): TeamSharePlan {
    return planTeamShares(
      bot.shares ?? [],
      people,
      orgId,
      (shareId) => this.deps.records.shareRoles.originOf(shareId),
      (accountId) => {
        const shareId = minted.get(accountId) ?? randomUUID()
        minted.set(accountId, shareId)
        return { shareId, addedAt: this.now() }
      }
    )
  }

  private teamShares(bot: Bot): Pick<BotTeamEveryoneView, 'teamShareIds' | 'byHandToo'> {
    const { shareRoles } = this.deps.records
    const ids = (bot.shares ?? [])
      .map((share) => share.shareId)
      .filter((shareId) => shareRoles.originOf(shareId))
    return {
      teamShareIds: ids.filter((shareId) => !shareRoles.originOf(shareId)?.byHandBefore),
      byHandToo: ids.filter((shareId) => shareRoles.originOf(shareId)?.byHandBefore)
    }
  }

  private bot(botId: string): Bot {
    const bot = this.deps.records.list().find((entry) => entry.id === botId)
    if (!bot) {
      throw new Error('That bot is gone.')
    }
    return bot
  }

  private load(): Record<string, SwitchedOn> {
    let text: string
    try {
      text = readFileSync(this.deps.file, 'utf8')
    } catch (error) {
      if (isFileMissing(error)) {
        return {}
      }
      throw error
    }
    try {
      return SwitchFile.parse(JSON.parse(text)).bots
    } catch (error) {
      console.error('[bots] could not read which bots the team has; none has one now:', error)
      return {}
    }
  }

  private async saveEntry(botId: string, entry: SwitchedOn): Promise<void> {
    await this.save({ ...this.load(), [botId]: entry })
  }

  private async save(bots: Record<string, SwitchedOn>): Promise<void> {
    await writeSecureFileAsync(this.deps.file, JSON.stringify({ v: 1, bots }, null, 2), {
      durable: true
    })
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work)
    this.tail = run.catch(() => {})
    return run
  }
}
