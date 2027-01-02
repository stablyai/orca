// What is done to a team's bot beside its record: its soul, memory, requests and automations. Its team's
// audit log hears who did it, who asked and how many lines, never a word of them.
import { isDeepStrictEqual } from 'node:util'
import type { Automation } from '#shared/automations/automation-definition'
import type { BotMemoryChange } from '#shared/bot-memory-lines'
import { accountOf, whoAsked, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { BotMemoryAuthor } from '#shared/bots/soul-memory/bot-memory-history'
import {
  getActiveRpcActor,
  getActiveRpcAgentSessionId
} from '../../runtime/rpc/callers/active-call'
import type { BotActingTurn } from '../access/bot-request-asker'
import { botOfSession } from '../chats/bot-session-tabs'
import type { BotController } from '../core/bot-controller'
import type { BotSoulChange } from '../soul-memory/bot-soul-record'
import type { BotWishAudit, StoredWish } from '../wishes/bot-wish-store'
import { MAX_COUNT, type TeamBotChange } from './team-bot-changes'

type Lines = Pick<TeamBotChange, 'added' | 'removed'>

const counts = (added: number, removed: number): Lines => ({
  added: Math.min(added, MAX_COUNT),
  removed: Math.min(removed, MAX_COUNT)
})

/** How many lines only one of the two has, whatever their order. */
function lineCounts(before: string, after: string): Lines {
  const left = new Map<string, number>()
  const linesOf = (text: string) => text.split(/\r?\n/).filter((line) => line.trim())
  const had = linesOf(before)
  for (const line of had) {
    left.set(line, (left.get(line) ?? 0) + 1)
  }
  const has = linesOf(after)
  let kept = 0
  for (const line of has) {
    const more = left.get(line) ?? 0
    if (more > 0) {
      left.set(line, more - 1)
      kept += 1
    }
  }
  return counts(has.length - kept, had.length - kept)
}

/** The one account these people are; absent as soon as one of them is somebody else or nobody Orca knows. */
function oneAccount(people: readonly BotRequestAsker[], ownerId: string): string | undefined {
  const accounts = new Set(
    people.map((one) => {
      const isOwner = one.kind === 'owner' || (one.kind === 'person' && one.role === 'owner')
      return isOwner ? ownerId : one.kind === 'person' ? accountOf(one, true) : undefined
    })
  )
  return accounts.size === 1 ? [...accounts][0] : undefined
}

const definitionOf = ({
  nextRunAt: _next,
  lastRunAt: _last,
  updatedAt: _at,
  ...rest
}: Automation) => rest

export class BotWorkReports {
  constructor(
    /** The newest turn of a chat. */
    private readonly turnOf: (
      sessionId: string
    ) => Promise<Pick<BotActingTurn, 'turnItemId' | 'wrote'>>,
    private readonly records: Pick<BotController, 'list' | 'shareRoles' | 'soul' | 'memory'>
  ) {
    records.soul.onChanged((change) => this.soulChanged(change))
    records.memory.onNoted((...change) => this.memoryChanged(...change))
  }

  private soulChanged({ botId, before, after, by }: BotSoulChange): void {
    // A request's own line says it.
    if (by.kind !== 'wish') {
      this.records.shareRoles.reportWork(
        botId,
        (team, caller) => {
          const change = { action: 'soul_changed' as const, ...lineCounts(before, after) }
          return by.kind === 'editor'
            ? { ...change, ...caller }
            : by.kind === 'chat'
              ? this.byBot(change, team.ownerId, by.sessionId, by.turnItemId ?? null)
              : change
        },
        by.kind === 'editor'
      )
    }
  }

  private memoryChanged(
    botId: string,
    by: BotMemoryAuthor,
    { added, removed }: BotMemoryChange,
    turnItemId?: string
  ): void {
    // Orca holding on to lines is no change, and a request's own line says it.
    if (by.kind === 'kept' || (by.kind === 'owner' && by.approved)) {
      return
    }
    const change = { action: 'memory_changed' as const, ...counts(added.length, removed.length) }
    this.records.shareRoles.reportWork(
      botId,
      (team, caller) => {
        if (by.kind === 'owner' || by.kind === 'undo') {
          return { ...change, ...caller }
        }
        if (by.kind === 'tidy-up') {
          return { ...change, byBot: true }
        }
        // No chat: another program, or one of several chats.
        return by.sessionId
          ? this.byBot(
              change,
              team.ownerId,
              by.sessionId,
              by.kind === 'chat' ? (turnItemId ?? null) : undefined
            )
          : change
      },
      true
    )
  }

  /** Told to the team the bot was on as it was answered, never to one it is on since. */
  readonly wishDecided = (
    { botId, file, people, decided }: StoredWish,
    audit: BotWishAudit
  ): void => {
    const { shareRoles } = this.records
    if (!audit || shareRoles.teamOf(botId)?.key !== audit.team) {
      return
    }
    // Somebody Orca can't name wanted it too, so no one person did.
    const asked = people.some(({ kind }) => kind === 'unknown') ? [] : whoAsked(people)
    shareRoles.reportWork(botId, (team) => ({
      action: decided?.how === 'no' ? 'request_declined' : 'request_approved',
      ...audit.by,
      file,
      person: oneAccount(asked, team.ownerId),
      ...(decided?.text ? lineCounts(decided.text.before, decided.text.after) : {})
    }))
  }

  /** What Orca does to one by itself is not told, nor an agent's own wait, which ends by itself. */
  automationChanged(before: Automation | null, after: Automation | null): void {
    const botId = (after ?? before)?.bot?.botId
    const same = before && after && isDeepStrictEqual(definitionOf(before), definitionOf(after))
    if (!botId || (after ?? before)?.once || same || !getActiveRpcActor()) {
      return
    }
    const action = !before
      ? 'automation_created'
      : after
        ? 'automation_changed'
        : 'automation_deleted'
    this.records.shareRoles.reportWork(botId, (team, caller) => {
      const sessionId = caller.byAgent ? getActiveRpcAgentSessionId() : undefined
      return sessionId && botOfSession(this.records, sessionId)?.id === botId
        ? this.byBot({ action }, team.ownerId, sessionId)
        : { action, ...caller }
    })
  }

  /** `turnItemId`: the turn that did it, null when it is not known; absent for the one running now. */
  private async byBot(
    change: TeamBotChange,
    ownerId: string,
    sessionId: string,
    turnItemId?: string | null
  ): Promise<TeamBotChange> {
    const by = { ...change, byBot: true as const }
    if (turnItemId === null) {
      return by
    }
    try {
      const turn = await this.turnOf(sessionId)
      // Another person's turn may have started since.
      return turnItemId === undefined || turn.turnItemId === turnItemId
        ? { ...by, person: oneAccount(turn.wrote ?? [], ownerId) }
        : by
    } catch (error) {
      console.warn('[bots] could not read who asked for a change to a team’s bot', error)
      return by
    }
  }
}
