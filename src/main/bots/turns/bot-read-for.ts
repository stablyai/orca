// Whether a bot's read is for someone who may only ask, as Orca tells the cloud. The owner's turn says
// owner (`botTurnFor`), and a teammate with full access gets what the owner gets.
import {
  actsForOwner,
  distinctAskers,
  OWNER_ACTS_FOR,
  type BotRequestAsker,
  type BotRequestPerson
} from '#shared/bots/access/bot-acts-for'
import { inlineUntrusted } from '#shared/quoted-text-fence'
import type { ConnectorTurnPerson } from '../../connector-cloud/connector-actions'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotActingTurn } from '../access/bot-request-asker'
import { stampedActsFor } from '../access/bot-stamped-askers'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { botOfSession } from '../chats/bot-session-tabs'
import { readNewestBotActingTurn } from './bot-acting-turn-read'
import {
  botTurnFor,
  peopleTurnIsFor,
  runningTurnOf,
  sameSession,
  whomPeopleAreFor
} from './bot-turn-for'

type RosterRuntime = { parts: { bots: Pick<OrcaRuntimeService['parts']['bots'], 'records'> } }

/** `whomPeopleAreFor` by today's access to the bot. */
export function whomByAccess(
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

export const isAnother = (whom: BotRequestAsker): boolean =>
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

/** What a turn others wrote in too starts for `whom` brings no permission of theirs. */
const relayedUnlessAlone = (turn: BotActingTurn, whom: BotRequestAsker): BotRequestAsker =>
  whom.kind === 'person' && !wroteAlone(turn, whom) ? { ...whom, relayed: true } : whom

/** Whose limits work for these people keeps to: the first who may only ask, with no permission of theirs
 *  once anybody else has a part in it. */
function limitedTo(
  runtime: RosterRuntime,
  botId: string,
  people: readonly BotRequestAsker[]
): BotRequestAsker {
  const limited = people
    .map((asker) => whomByAccess(runtime, botId, [asker]))
    .find((whom) => whom.kind === 'person')
  return limited && people.length > 1
    ? { ...limited, relayed: true }
    : (limited ?? whomByAccess(runtime, botId, people))
}

/** What a person is told where their own access couldn't be used; it says nothing about any place. */
export function whyNotAsThem({ name }: BotRequestPerson): string {
  const who = inlineUntrusted(name ?? '', 120) || 'the person asking'
  return `No channel can be read for ${who} here, not even one they are in: others wrote in the request, a card was answered, or another assistant passed it on. They can ask for it again in one message of their own.`
}

const NOT_THE_OWNER = { kind: 'unknown', notOwner: true } as const

/** Whom a read is for. `turnFor`: as the cloud hears it, absent for a teammate with full access and
 *  where nobody is named. `person`: whom the cloud reads as, only when they alone wrote the turn, as
 *  the chat Orca verified the read came from (`verifiedSessionId`) says; `notAlone`: them, when they
 *  didn't. */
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
  notAlone?: BotRequestPerson
  turn?: BotActingTurn
}> {
  const another = { turnFor: 'someone_else', whom: NOT_THE_OWNER } as const
  if (verifiedSessionId !== undefined && !sameSession(verifiedSessionId, sessionId)) {
    return another
  }
  try {
    // One look, so whoever is named is who the turn was judged by.
    const turn = known ?? (await runningTurnOf(runtime, sessionId))
    const whom = whomBotTurnIsFor(runtime, botId, turn)
    const actsFor = await botTurnFor(runtime, sessionId, { verifiedSessionId }, turn)
    // An automation's run may act for the owner and still read for whoever had it made.
    if (actsFor === 'owner' && !isAnother(whom)) {
      return { turnFor: 'owner', whom: { kind: 'owner' } }
    }
    if (whom.kind === 'person') {
      const verified = verifiedSessionId !== undefined
      const named = wroteAlone(turn, whom) ? { person: whom } : { notAlone: whom }
      return { ...another, whom, ...(verified ? named : {}) }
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
      return [relayedUnlessAlone(turn, whom)]
    }
    // A teammate with full access in the owner's chat starts and goes on with work as the owner does.
    const asOwner = whom.kind === 'owner' && turn.askers.some(({ kind }) => kind === 'owner')
    return asOwner && !actsForOwner(people) ? [...OWNER_ACTS_FOR] : people
  } catch (error) {
    console.warn('[bots] could not read whom a turn starts work for', error)
    return [{ kind: 'unknown', notOwner: true }]
  }
}

/** Whoever opened a turn, or everyone the work behind the mail that did is for. */
function openerOf(turn: BotActingTurn): readonly BotRequestAsker[] {
  const { reportFor, isFor } = turn.goesOn ?? turn
  return reportFor ?? isFor?.asked ?? peopleTurnIsFor(turn)
}

/** Whom a question a chat's running turn asks is for, whoever opened the turn first. */
export async function questionIsFor(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<BotRequestAsker[]> {
  const read = () => runningTurnOf(runtime, sessionId)
  try {
    const turn = await read().catch(read)
    const people = distinctAskers([...openerOf(turn), ...peopleTurnIsFor(turn)])
    // Whoever only answered an earlier card has no part in this one.
    const named = people.filter((asker) => asker.kind !== 'unknown' || asker.notOwner)
    return named.length > 0 ? named : people
  } catch (error) {
    console.warn('[bots] could not read whom a question is for', error)
    return [NOT_THE_OWNER]
  }
}

/** Whether the owner opened the newest turn of a chat outside any bot's home. */
async function ownerOpened(runtime: OrcaRuntimeService, sessionId: string): Promise<boolean> {
  const reads = await (await requireStructuredHost(runtime)).journalReads(sessionId)
  const { wrote = [] } = await readNewestBotActingTurn(reads, {
    requestIdsOf: () => [],
    botRequestActsFor: () => null,
    conversationActsFor: [],
    conversationWorkspaceId: null
  })
  return wrote[0]?.kind === 'owner'
}

/** Who has a caller change bot `botId`'s automations: whoever opened a bot chat's running turn, in
 *  whomever's chat; elsewhere the owner when they opened the chat's turn, or whoever a helper's task was
 *  started for, once it is over only while an agent still runs in its terminal. Undefined for anyone
 *  else. Throws when a bot chat's turn can't be read. */
export async function whomCallerWorksFor(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  terminal: { terminalHandle?: string; paneKey?: string } | undefined,
  botId?: string
): Promise<BotRequestAsker | undefined> {
  const { bots, records, agents, orchestration } = runtime.parts
  const bot = sessionId ? botOfSession(bots.records, sessionId) : null
  const judgedBy = botId ?? bot?.id ?? ''
  if (sessionId && bot) {
    const read = () => runningTurnOf(runtime, sessionId)
    const turn = await read().catch(read)
    return relayedUnlessAlone(turn, limitedTo(runtime, judgedBy, openerOf(turn)))
  }
  if (sessionId && (await ownerOpened(runtime, sessionId).catch(() => false))) {
    return { kind: 'owner' }
  }
  const root = sessionId && isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : null
  const { terminalHandle = '', paneKey } = (!sessionId && terminal) || {}
  // A restart gives the pane a new handle; its shell keeps the old one.
  const handle = root
    ? formatOrcaSessionAddress(root)
    : (paneKey && records.getTerminalHandleForPaneKey(paneKey)) || terminalHandle
  const db = handle || paneKey ? orchestration.getExistingOrchestrationDb() : null
  if (!db) {
    return undefined
  }
  const stamp = root && db.dispatchBriefs.workerChatStamp(root)
  const over = root ? undefined : db.dispatchLookup.getLatestDispatchForTerminal(handle, paneKey)
  const task =
    db.dispatchLookup.getActiveDispatchForTerminal(handle, paneKey) ??
    (over && (await agents.isTerminalRunningAgent(handle)) ? over : undefined)
  const people = stamp ? stampedActsFor(stamp) : task && db.dispatchBriefs.workersActedFor(task.id)
  return people && limitedTo(runtime, judgedBy, people)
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
