// "Everyone on the team": keeps each switched-on bot's shares in step with the team's list. Which bots
// are on, for which team and when it was last read is in a file of its own, beside the shares' roles.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import type { BotShareOrigin } from '#shared/bots/sharing/bot-share-role'
import { BOT_MAX_SHARES, type BotShare } from '#shared/bots/sharing/bot-team-shares'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'
import type { BotController } from '../core/bot-controller'
import type { TeamListRead } from './team-list-read'
import { wantedShares, type TeamNow, type WantedShares } from './team-share-plan'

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
    const shares = this.bot(botId).shares ?? []
    const fromTeam = shares
      .map(({ shareId }) => shareId)
      .filter((shareId) => this.originOf(shareId))
    const people = {
      teamShareIds: fromTeam.filter((shareId) => !this.originOf(shareId)?.byHandBefore),
      byHandToo: fromTeam.filter((shareId) => this.originOf(shareId)?.byHandBefore)
    }
    if (on) {
      const { teamName, leftOut, paused } = on
      return { teamName, on: true, ...people, tooMany: false, leftOut, paused }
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
    const tooMany =
      read?.kind === 'team' && this.wanted(shares, { ...team, people: read.people }).leftOut > 0
    return { teamName: team.teamName, on: false, ...people, tooMany, leftOut: 0, paused: false }
  }

  async set(botId: string, on: boolean): Promise<void> {
    await this.serialize(async () => {
      if (on === (this.load()[botId] !== undefined)) {
        return
      }
      if (!on) {
        await this.turnOff(botId)
        return
      }
      const active = this.deps.activeTeam()
      const ownerId = this.deps.account()
      const read = active && ownerId ? await this.reader()(active.orgId, ownerId) : null
      if (!active || !ownerId || read?.kind !== 'team') {
        throw new Error('Couldn’t read who is on the team. Try again.')
      }
      const team = { orgId: active.orgId, people: read.people }
      if (this.wanted(this.bot(botId).shares ?? [], team).leftOut > 0) {
        throw new Error(`${active.teamName} has too many people.`)
      }
      // Saved first: a share from the team with no switch behind it is ended by the next sync.
      const entry = { ...active, ownerId, readAt: this.now(), leftOut: 0, paused: false }
      await this.save({ ...this.load(), [botId]: entry })
      await this.apply(botId, team)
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
    })
  }

  private async syncBot(botId: string, readTeam: TeamReader): Promise<void> {
    // Off, sharing keeps everything as it is stored.
    if (!this.deps.sharingOn()) {
      return
    }
    const on = this.load()[botId]
    const read = on ? await readTeam(on.orgId, on.ownerId) : null
    if (!on || read?.kind === 'not-on-it') {
      await this.turnOff(botId)
    } else if (read?.kind === 'team') {
      const leftOut = await this.apply(botId, { orgId: on.orgId, people: read.people })
      const entry = { ...on, leftOut, readAt: this.now(), paused: false }
      await this.save({ ...this.load(), [botId]: entry })
    } else if (this.now() - on.readAt > TEAM_UNREAD_PAUSE_MS) {
      await this.apply(botId, 'paused')
      await this.save({ ...this.load(), [botId]: { ...on, paused: true } })
    }
  }

  private async turnOff(botId: string): Promise<void> {
    const { [botId]: on, ...rest } = this.load()
    if (on) {
      await this.save(rest)
    }
    await this.apply(botId, 'off')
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

  /** The one place that changes who has the bot: the difference to `wantedShares`. Answers whom it
   *  has no room for. */
  private async apply(botId: string, team: TeamNow): Promise<number> {
    const { records, endShare } = this.deps
    const before = this.bot(botId).shares ?? []
    const { shares, origins, leftOut } = this.wanted(before, team)
    // Roles first, so nobody has the bot without theirs for a moment.
    await this.saveOrigins([...origins])
    const kept = new Set(shares.map((share) => share.shareId))
    for (const { shareId } of before.filter((share) => !kept.has(share.shareId))) {
      await endShare(botId, shareId)
    }
    const had = new Set(before.map((share) => share.shareId))
    const added = shares.filter((share) => !had.has(share.shareId))
    const joined = new Map(
      shares.filter((share) => !before.includes(share)).map((share) => [share.shareId, share])
    )
    if (joined.size > 0) {
      // On the list as it is by now: the owner may have changed it meanwhile.
      await records.update(botId, ({ shares: saved = [] }) => {
        const next = saved.map((share) => joined.get(share.shareId) ?? share)
        const accounts = new Set(next.map((share) => share.kind === 'account' && share.accountId))
        const free = added.filter(
          (share) => share.kind === 'account' && !accounts.has(share.accountId)
        )
        return { shares: [...next, ...free].slice(0, BOT_MAX_SHARES) }
      })
    }
    await this.saveOrigins(
      before.flatMap(({ shareId }) => (origins.has(shareId) ? [] : [[shareId, null]]))
    )
    return leftOut
  }

  private async saveOrigins(origins: [string, BotShareOrigin | null][]): Promise<void> {
    const changed = origins.filter(
      ([shareId, origin]) => !isDeepStrictEqual(this.originOf(shareId) ?? null, origin)
    )
    if (changed.length > 0) {
      await this.deps.records.shareRoles.save(Object.fromEntries(changed))
    }
  }

  private wanted(shares: readonly BotShare[], team: TeamNow): WantedShares {
    return wantedShares(
      shares,
      (shareId) => this.originOf(shareId),
      team,
      () => ({ shareId: randomUUID(), addedAt: this.now() })
    )
  }

  private originOf(shareId: string): BotShareOrigin | undefined {
    return this.deps.records.shareRoles.originOf(shareId)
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
