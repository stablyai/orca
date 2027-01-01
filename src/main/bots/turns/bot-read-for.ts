// Whether a bot's read is for someone who may only ask, as Orca tells the cloud. The owner's turn says
// owner (`botTurnFor`), and a teammate with full access gets what the owner gets.
import {
  actsForOwner,
  askedBy,
  distinctAskers,
  isOnePerson,
  whoAsked,
  OWNER_ACTS_FOR,
  type BotRequestAsker,
  type BotRequestPerson,
  type DispatchAsker
} from '#shared/bots/access/bot-acts-for'
import { inlineUntrusted } from '#shared/quoted-text-fence'
import type { Bot } from '#shared/bot-types'
import type { ConnectorTurnPerson } from '../../connector-cloud/connector-actions'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import { dispatchCreator } from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import type { BotActingTurn } from '../access/bot-request-asker'
import { stampedActsFor } from '../access/bot-stamped-askers'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { botOfSession } from '../chats/bot-session-tabs'
import { readNewestBotActingTurn } from './bot-acting-turn-read'
import {
  botTurnFor,
  openerOf,
  peopleTurnIsFor,
  relayedUnlessAlone,
  runningTurnOf,
  sameSession,
  turnsWorkIsFor,
  whomPeopleAreFor,
  wroteAlone
} from './bot-turn-for'

type RosterRuntime = { parts: { bots: Pick<OrcaRuntimeService['parts']['bots'], 'records'> } }

/** `whomPeopleAreFor` by today's access to the bot. */
export function whomByAccess(
  runtime: RosterRuntime,
  botId: string,
  people: readonly BotRequestAsker[],
  toChange = false
): BotRequestAsker {
  const { shareRoles } = runtime.parts.bots.records
  return whomPeopleAreFor(
    people,
    (accountId) => shareRoles.accessOf({ botId, accountId }) === 'full',
    toChange && shareRoles.teamOf(botId) !== undefined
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

/** Whose limits work for these people keeps to: the first who may only ask, with no permission of theirs
 *  once anybody else has a part in it. `toChange`: for what they may change of the bot, by its team. */
function limitedTo(
  runtime: RosterRuntime,
  botId: string,
  asked: readonly BotRequestAsker[],
  toChange: boolean
): BotRequestAsker {
  const people = distinctAskers(asked)
  const limited = people
    .map((asker) => whomByAccess(runtime, botId, [asker], toChange))
    .find((whom) => whom.kind === 'person')
  return limited && people.length > 1
    ? { ...limited, relayed: true }
    : (limited ?? whomByAccess(runtime, botId, people, toChange))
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

/** `turnsWorkIsFor` a bot chat's running turn, by who has full access to that bot; undefined for any
 *  other caller. `forDispatch`: as a Dispatch keeps it, saying too who counts as the owner and whether
 *  others wrote in the turn. */
export async function startedWorkIsFor(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  forDispatch = false
): Promise<DispatchAsker[] | undefined> {
  const bot = sessionId ? botOfSession(runtime.parts.bots.records, sessionId) : null
  if (!sessionId || !bot) {
    return undefined
  }
  try {
    // The record outlives a passing read error, so it is read again before it says someone else.
    const turn = await runningTurnOf(runtime, sessionId).catch(() =>
      runningTurnOf(runtime, sessionId)
    )
    const others =
      forDispatch && !isOnePerson(turn.wrote ?? []) ? { withOthers: true as const } : {}
    const people = peopleTurnIsFor(turn)
    const whom = whomByAccess(runtime, bot.id, people)
    if (isAnother(whom)) {
      const asked = limitedTo(runtime, bot.id, openerOf(turn), false)
      return distinctAskers([...whoAsked([askedBy(asked)]).map(askedBy), whom]).map((one) => ({
        ...relayedUnlessAlone(turn, one),
        ...others
      }))
    }
    // A teammate with full access in the owner's chat starts and goes on with work as the owner does.
    if (
      whom.kind === 'owner' &&
      turn.askers.some(({ kind }) => kind === 'owner') &&
      !actsForOwner(people)
    ) {
      const [asked] = openerOf(turn)
      const as = forDispatch && asked?.kind === 'person' ? { as: asked } : {}
      return [{ kind: 'owner', ...as, ...others }]
    }
    return turnsWorkIsFor(turn).map((one) => ({ ...one, ...others }))
  } catch (error) {
    console.warn('[bots] could not read whom a turn starts work for', error)
    return [{ kind: 'unknown', notOwner: true }]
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
  const bot = sessionId ? botOfSession(runtime.parts.bots.records, sessionId) : null
  if (sessionId && bot) {
    const read = () => runningTurnOf(runtime, sessionId)
    const turn = await read().catch(read)
    return relayedUnlessAlone(turn, limitedTo(runtime, botId ?? bot.id, openerOf(turn), true))
  }
  const helper = await helperWorksFor(runtime, sessionId, terminal)
  return helper && limitedTo(runtime, botId ?? helper.bot?.id ?? '', helper.asked, true)
}

/** Who asked for the work of a caller outside any bot's home, as `whomCallerWorksFor` finds them, and the
 *  bot whose chat started it. `notOwner`: somebody Orca can't name asked too. `dispatch`: its newest
 *  task. */
export async function helperWorksFor(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  terminal: { terminalHandle?: string; paneKey?: string } | undefined
): Promise<
  | {
      asked: readonly BotRequestAsker[]
      notOwner?: boolean
      bot: Bot | null
      dispatch?: DispatchContextRow
    }
  | undefined
> {
  const { bots, records, agents, orchestration } = runtime.parts
  if (sessionId && (await ownerOpened(runtime, sessionId).catch(() => false))) {
    return { asked: OWNER_ACTS_FOR, bot: null }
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
  if (!people) {
    return undefined
  }
  const id = (stamp && root && db.dispatchBriefs.workerChatDispatch(root)) || task?.id
  const dispatch = id ? db.dispatches.getDispatchContextById(id) : undefined
  const starter = dispatch && dispatchCreator(db, dispatch).sessionId
  const notOwner = people.some((one) => one.kind === 'unknown' && one.notOwner)
  return {
    asked: whoAsked(people),
    notOwner,
    bot: starter ? botOfSession(bots.records, starter) : null,
    dispatch
  }
}

/** `answers`: a question's answer, which a worker that finished still takes, at its newest Dispatch. */
type WorkerMail = { to: string; redirectedDispatchId?: string; answers?: boolean }

/** Adds a bot chat's running turn to whom a worker it writes to works for, when the turn is for someone
 *  who may only ask; the owner's own mail never widens it. Undefined for any other sender. */
export function joinsWorkersItMails(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined
): Promise<(mail: WorkerMail) => void> | undefined {
  const bot = sessionId ? botOfSession(runtime.parts.bots.records, sessionId) : null
  return bot
    ? startedWorkIsFor(runtime, sessionId, true).then(
        (people = []) =>
          ({ to, redirectedDispatchId, answers }) => {
            const db = runtime.parts.orchestration.getOrchestrationDb()
            const id =
              redirectedDispatchId ??
              (to.startsWith('dispatch:')
                ? to.slice('dispatch:'.length)
                : (
                    db.dispatchLookup.getActiveDispatchForIdentity(to) ??
                    (answers ? db.dispatchLookup.getLatestDispatchForTerminal(to) : undefined)
                  )?.id)
            if (!id) {
              return
            }
            if (isAnother(whomByAccess(runtime, bot.id, people))) {
              db.dispatchBriefs.joinDispatchActsFor(id, people, answers)
            } else {
              db.dispatchBriefs.keepAnswerWithAsker(id, people)
            }
          }
      )
    : undefined
}
