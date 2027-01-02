// What is done to a team's bot beside its record: its soul, memory, requests and automations. Its team's
// audit log hears who did it, who asked and how many lines, never a word of them.
import { isDeepStrictEqual } from 'node:util'
import type { Automation } from '#shared/automations/automation-definition'
import type { BotMemoryChange } from '#shared/bot-memory-lines'
import {
  accountOf,
  isOnePerson,
  whoAsked,
  type DispatchAsker
} from '#shared/bots/access/bot-acts-for'
import type { BotMemoryAuthor } from '#shared/bots/soul-memory/bot-memory-history'
import {
  getActiveRpcActor,
  getActiveRpcAgentSessionId
} from '../../runtime/rpc/callers/active-call'
import type { BotActingTurn } from '../access/bot-request-asker'
import { botOfSession } from '../chats/bot-session-tabs'
import type { BotController } from '../core/bot-controller'
import type { BotSoulChange } from '../soul-memory/bot-soul-record'
import type { StoredWish } from '../wishes/bot-wish-store'
import { MAX_COUNT, type BotAuditCall, type TeamBotChange } from './team-bot-changes'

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

/** The one account these people are, by Orca's record; absent once anybody else may be among them. */
function oneAccount(people: readonly DispatchAsker[], ownerId: string): string | undefined {
  const [one] = people
  if (!one || !isOnePerson(people)) {
    return undefined
  }
  // An Admin whose work counts as the owner's is still themself.
  const person = one.kind === 'owner' ? one.as : one
  return !person || (person.kind === 'person' && person.role === 'owner')
    ? ownerId
    : person.kind === 'person'
      ? accountOf(person, true)
      : undefined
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
    records.soul.onChanged = (change) => this.soulChanged(change)
    records.memory.onNoted((...change) => this.memoryChanged(...change))
  }

  private soulChanged({ botId, before, after, by, audit }: BotSoulChange): void {
    // A request's own line says it.
    if (by?.kind !== 'wish') {
      this.records.shareRoles.reportWork(botId, audit, (team) => {
        const change = { action: 'soul_changed' as const, ...lineCounts(before, after) }
        return by?.kind === 'chat'
          ? this.byBot(change, team.ownerId, by.sessionId, by.turnItemId ?? null)
          : { ...change, ...(by ? audit.by : {}) }
      })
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
    const { shareRoles } = this.records
    const audit = shareRoles.auditOf(botId, true)
    shareRoles.reportWork(botId, audit, (team) => {
      const change = { action: 'memory_changed' as const, ...counts(added.length, removed.length) }
      if (by.kind === 'owner' || by.kind === 'undo') {
        return { ...change, ...audit?.by }
      }
      if (by.kind === 'tidy-up') {
        return { ...change, byBot: true }
      }
      // A chat's turn that did not edit the file itself: another program may have.
      return by.kind === 'bot' || turnItemId
        ? this.byBot(change, team.ownerId, by.sessionId, turnItemId)
        : change
    })
  }

  /** Told to the team the bot was on as it was answered, never to one it is on since. */
  readonly wishDecided = (
    { botId, file, people, decided }: StoredWish,
    audit: BotAuditCall | undefined
  ): void =>
    this.records.shareRoles.reportWork(botId, audit, (team) => ({
      action: decided?.how === 'no' ? 'request_declined' : 'request_approved',
      ...audit?.by,
      file,
      // Somebody Orca can't name wanted it too, so no one person did.
      person: people.some(({ kind }) => kind === 'unknown')
        ? undefined
        : oneAccount(whoAsked(people), team.ownerId),
      ...(decided?.text ? lineCounts(decided.text.before, decided.text.after) : {})
    }))

  /** What Orca does to one by itself is not told, nor an agent's own wait, which ends by itself. */
  automationChanged(before: Automation | null, after: Automation | null): void {
    const botId = (after ?? before)?.bot?.botId
    if (before && after && before.bot?.botId !== botId) {
      this.automationChanged(before, null)
      this.automationChanged(null, after)
      return
    }
    const { shareRoles } = this.records
    const audit = botId && getActiveRpcActor() ? shareRoles.auditOf(botId) : undefined
    const same =
      audit && before && after && isDeepStrictEqual(definitionOf(before), definitionOf(after))
    if (!botId || (after ?? before)?.once || same) {
      return
    }
    const action = !before
      ? 'automation_created'
      : after
        ? 'automation_changed'
        : 'automation_deleted'
    const sessionId = audit?.by.byAgent ? getActiveRpcAgentSessionId() : undefined
    shareRoles.reportWork(botId, audit, (team) =>
      sessionId && botOfSession(this.records, sessionId)?.id === botId
        ? this.byBot({ action }, team.ownerId, sessionId)
        : { action, ...audit?.by }
    )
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
