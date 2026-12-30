// Whether a bot's read is for someone who may only ask, as Orca tells the cloud. The owner's turn says
// owner (`botTurnFor`), and a teammate with full access gets what the owner gets.
import {
  actsForOwner,
  distinctAskers,
  OWNER_ACTS_FOR,
  type BotRequestAsker,
  type BotRequestPerson
} from '#shared/bots/access/bot-acts-for'
import type { ConnectorTurnPerson } from '../../connector-cloud/connector-actions'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotActingTurn } from '../access/bot-request-asker'
import { botOfSession } from '../chats/bot-session-tabs'
import {
  botTurnFor,
  peopleTurnIsFor,
  runningTurnOf,
  sameSession,
  whomPeopleAreFor
} from './bot-turn-for'

type RosterRuntime = { parts: { bots: Pick<OrcaRuntimeService['parts']['bots'], 'records'> } }

/** `whomPeopleAreFor` by today's access to the bot. */
function whomByAccess(
  runtime: RosterRuntime,
  botId: string,
  people: readonly BotRequestAsker[]
): BotRequestAsker {
  const { shareRoles } = runtime.parts.bots.records
  return whomPeopleAreFor(
    people,
    (accountId) => shareRoles.accessOf({ botId, accountId }) === 'full'
  )
}

const isAnother = (whom: BotRequestAsker): boolean =>
  whom.kind === 'person' || (whom.kind === 'unknown' && whom.notOwner === true)

/** Whom a turn is for, in a chat of any app or of none. */
export const whomBotTurnIsFor = (
  runtime: RosterRuntime,
  botId: string,
  turn: BotActingTurn
): BotRequestAsker => whomByAccess(runtime, botId, peopleTurnIsFor(turn))

/** Whether `whom` alone wrote the turn, by Orca's record of each message. */
function wroteAlone(turn: BotActingTurn, whom: BotRequestPerson): boolean {
  const [writer, another] = distinctAskers([...(turn.wrote ?? []), whom])
  return (
    Boolean(turn.wrote?.length) && !another && writer?.kind === 'person' && writer.relayed !== true
  )
}

const NOT_THE_OWNER = { kind: 'unknown', notOwner: true } as const

/** Whom a read is for. `turnFor`: as the cloud hears it, absent for a teammate with full access and
 *  where nobody is named. `person`: whom the cloud reads as, only when they alone wrote the turn, as
 *  the chat Orca verified the read came from (`verifiedSessionId`) says. */
export async function whomReadIsFor(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string,
  verifiedSessionId: string | undefined,
  known?: BotActingTurn
): Promise<{
  turnFor?: 'owner' | 'someone_else'
  whom: BotRequestAsker
  person?: BotRequestPerson
  turn?: BotActingTurn
}> {
  const another = { turnFor: 'someone_else', whom: NOT_THE_OWNER } as const
  if (verifiedSessionId !== undefined && !sameSession(verifiedSessionId, sessionId)) {
    return another
  }
  try {
    // One look, so whoever is named is who the turn was judged by.
    const turn = known ?? (await runningTurnOf(runtime, sessionId))
    if ((await botTurnFor(runtime, sessionId, { verifiedSessionId }, turn)) === 'owner') {
      return { turnFor: 'owner', whom: { kind: 'owner' } }
    }
    const whom = whomBotTurnIsFor(runtime, botId, turn)
    if (whom.kind === 'person') {
      const named = verifiedSessionId !== undefined && wroteAlone(turn, whom)
      return { ...another, whom, ...(named ? { person: whom } : {}) }
    }
    // Only a chat from before Orca kept whom it acts for can't say: the turn's askers count its people.
    return isAnother(whom) ||
      (verifiedSessionId === undefined && turn.askers.some((asker) => asker.kind !== 'unknown'))
      ? another
      : { whom, turn }
  } catch (error) {
    console.warn('[bots] could not read whom a read is for', error)
    return another
  }
}

/** The person a read is for, as the cloud takes them: by their login in the app they asked in, or by
 *  their Orca account, whose linked login it looks up where the read is. */
export function turnPersonOf(whom?: BotRequestPerson): ConnectorTurnPerson | undefined {
  if (whom?.role !== 'member') {
    return undefined
  }
  const { source, userId } = whom
  const workspaceId = source === 'orca' ? source : whom.workspaceId
  return workspaceId ? { source, workspaceId, userId } : undefined
}

/** Everyone the work a bot chat's running turn starts is for, as its record keeps them; undefined for
 *  any other caller. */
export async function startedWorkIsFor(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined
): Promise<BotRequestAsker[] | undefined> {
  const bot = sessionId ? botOfSession(runtime.parts.bots.records, sessionId) : null
  if (!sessionId || !bot) {
    return undefined
  }
  try {
    // The record outlives a passing read error, so it is read again before it says someone else.
    const turn = await runningTurnOf(runtime, sessionId).catch(() =>
      runningTurnOf(runtime, sessionId)
    )
    const people = peopleTurnIsFor(turn)
    const whom = whomByAccess(runtime, bot.id, people)
    if (isAnother(whom)) {
      return [whom.kind === 'person' && !wroteAlone(turn, whom) ? { ...whom, relayed: true } : whom]
    }
    // A teammate with full access in the owner's chat starts and goes on with work as the owner does.
    const asOwner = whom.kind === 'owner' && turn.askers.some(({ kind }) => kind === 'owner')
    return asOwner && !actsForOwner(people) ? [...OWNER_ACTS_FOR] : people
  } catch (error) {
    console.warn('[bots] could not read whom a turn starts work for', error)
    return [{ kind: 'unknown', notOwner: true }]
  }
}

/** `answers`: a question's answer, which a worker that finished still takes, at its newest Dispatch. */
type WorkerMail = { to: string; redirectedDispatchId?: string; answers?: boolean }

/** Adds a bot chat's running turn to whom a worker it writes to works for, when the turn is for someone
 *  who may only ask; the owner's own mail changes nothing. Undefined for any other sender. */
export function joinsWorkersItMails(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined
): Promise<(mail: WorkerMail) => void> | undefined {
  const bot = sessionId ? botOfSession(runtime.parts.bots.records, sessionId) : null
  return bot
    ? startedWorkIsFor(runtime, sessionId).then(
        (people = []) =>
          ({ to, redirectedDispatchId, answers }) => {
            if (!isAnother(whomByAccess(runtime, bot.id, people))) {
              return
            }
            const db = runtime.parts.orchestration.getOrchestrationDb()
            const id =
              redirectedDispatchId ??
              (to.startsWith('dispatch:')
                ? to.slice('dispatch:'.length)
                : (
                    db.dispatchLookup.getActiveDispatchForIdentity(to) ??
                    (answers ? db.dispatchLookup.getLatestDispatchForTerminal(to) : undefined)
                  )?.id)
            if (id) {
              db.dispatchBriefs.joinDispatchActsFor(id, people, answers)
            }
          }
      )
    : undefined
}
