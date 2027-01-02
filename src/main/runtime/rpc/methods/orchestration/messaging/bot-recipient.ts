/** Mail that reaches a bot from outside it: by `bot:<name|id>`, its session's address, or the Run its
 * chat coordinates. Orca resolves the receiving bot first, then reads who the sending turn is for from
 * its own record, never the model's. */

import type { Bot } from '#shared/bot-types'
import { botOfAddress, parseBotAddress } from '#shared/bot-roster'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { botShareAskerOf } from '#shared/bots/chats/bot-home-of'
import type {
  BotActingTurn,
  BotRequestConversation
} from '../../../../../bots/access/bot-request-asker'
import { stampedActsFor } from '../../../../../bots/access/bot-stamped-askers'
import { withCarriedAskers } from '../../../../../bots/access/bot-request-askers-of'
import type { AutomationTriggeredBy, BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import {
  BOT_REQUEST_GROUP_WORKER_REFUSAL,
  botNotHere,
  type BotRequestRefusal
} from '../../../../../bots/requests/bot-request-policy'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { mayNameSession, readSessionRecipient } from './session-recipient'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { PairedSender } from '#shared/orchestration/mailbox/paired-sender-name'
import { isOwnBackgroundWake, toOtherChat } from './bot-chat-self-mail'
import { readBotTurn } from './bot-turn-read'

export { readBotTurn, toOtherChat }

/** `chat` is the chat an address names; null when the bot is named, which reaches its Home Chat.
 *  `newChat`: sent with `--chat new`, so it lands in a chat the bot starts for it. */
export type ReceivingBot = {
  bot: Bot
  via: 'alias' | 'address'
  chat: OrcaSessionId | null
  newChat?: boolean
}

export function refuse(refusal: BotRequestRefusal): never {
  throw new OrchestrationError(refusal.code, refusal.message)
}

type AddressReach =
  | { kind: 'none' }
  | { kind: 'bot'; receiving: ReceivingBot }
  | { kind: 'session' }

/** What an address may reach, decided without waiting: a bot by name (an unknown name is refused), a
 *  Run a bot's chat coordinates, or a session to look up. A Run's own workers mail it as ever. */
export function botAddressReach(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  to: string,
  sender: OrchestrationCallerIdentity,
  { fromPairedComputer = false }: { fromPairedComputer?: boolean } = {}
): AddressReach {
  const name = parseBotAddress(to)
  const bots = runtime.parts.bots.records.list()
  if (name !== null) {
    const bot = botOfAddress(bots, name)
    // Mail another computer sent here with --on: it chose this computer, and our --on names mean nothing there.
    const paired = fromPairedComputer ? undefined : runtime.parts.bots.pairedBotRosters.lastRead()
    return bot
      ? { kind: 'bot', receiving: { bot, via: 'alias', chat: null } }
      : refuse(botNotHere(name, runtime.parts.bots.records, paired))
  }
  if (bots.length === 0) {
    return { kind: 'none' }
  }
  if (to.startsWith('run:')) {
    const runId = to.slice('run:'.length)
    const member =
      db.dispatchLookup.getActiveDispatchForIdentity(sender.address, sender.paneKey ?? undefined)
        ?.run_id === runId
    const run = member ? undefined : db.runs.getRun(runId)
    const coordinator = run ? currentRunCoordinatorOrcaSessionId(run) : null
    const bot = coordinator ? botOfSession(runtime.parts.bots.records, coordinator) : null
    const chat = coordinator && isOrcaSessionId(coordinator) ? coordinator : null
    return bot ? { kind: 'bot', receiving: { bot, via: 'address', chat } } : { kind: 'none' }
  }
  return mayNameSession(to) ? { kind: 'session' } : { kind: 'none' }
}

/** Whether an address could reach a bot; decided without waiting, so other mail is stored as before. */
export function mayReachBot(
  runtime: OrcaRuntimeService,
  to: string,
  sender: OrchestrationCallerIdentity
): boolean {
  return (
    botAddressReach(runtime, runtime.parts.orchestration.getOrchestrationDb(), to, sender).kind !==
    'none'
  )
}

/** The bot an address reaches, or null when it reaches no bot. */
export async function receivingBot(
  runtime: OrcaRuntimeService,
  reach: AddressReach,
  to: string
): Promise<ReceivingBot | null> {
  if (reach.kind !== 'session') {
    return reach.kind === 'bot' ? reach.receiving : null
  }
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  // A bot is only ever a chat, so a terminal agent here reaches no bot.
  const session = readSessionRecipient(to, readAgentSessionRecordStore(), null)
  const sessionId = session && 'sessionId' in session ? session.sessionId : null
  const bot = sessionId ? botOfSession(runtime.parts.bots.records, sessionId) : null
  return bot && sessionId ? { bot, via: 'address', chat: sessionId } : null
}

/** Who sends: the chat it acts from (a worker acts for the chat that started it), and that chat's bot. */
export type ActingSender = {
  sessionId: string | null
  bot: Bot | null
  turn: BotActingTurn
  conversation: BotRequestConversation | null
  /** What started the sending conversation when an automation did, for the record. */
  triggeredBy?: AutomationTriggeredBy | null
  /** A bot's worker's Dispatch: it acts for its conversation's record, not another asker's newer turn. */
  worker?: string
  /** The sender has neither an identified chat session nor a worker Dispatch. */
  sessionless?: true
  /** The sending worker's own Dispatch, whoever started it. */
  dispatchId?: string
}

const OWNER_TURN: BotActingTurn = {
  rootItemId: null,
  askers: [{ kind: 'owner' }],
  askedBy: [{ kind: 'owner' }],
  request: null,
  actingOnRequestId: null,
  requestIds: [],
  wokenAt: null
}

// A worker can be started by another worker; the chat at the top of that line is who it acts for.
const MAX_CREATOR_HOPS = 8

export function creatorSession(
  db: OrchestrationDb,
  sender: OrchestrationCallerIdentity
): { sessionId: string | null; dispatchId: string | null; terminalCreated: boolean } {
  const dispatch = db.dispatchLookup.getActiveDispatchForIdentity(
    sender.address,
    sender.paneKey ?? undefined
  )
  return dispatch
    ? { ...dispatchCreator(db, dispatch), dispatchId: dispatch.id }
    : { sessionId: null, dispatchId: null, terminalCreated: false }
}

/** The chat at the top of the line of workers that started a Dispatch, or that a terminal did. */
export function dispatchCreator(
  db: OrchestrationDb,
  started: DispatchContextRow
): { sessionId: string | null; terminalCreated: boolean } {
  let dispatch = started
  for (let hop = 0; hop < MAX_CREATOR_HOPS && dispatch.creator_dispatch_id; hop += 1) {
    const creator = db.dispatches.getDispatchContextById(dispatch.creator_dispatch_id)
    if (!creator) {
      break
    }
    dispatch = creator
  }
  return {
    sessionId: dispatch.creator_orca_session_id,
    terminalCreated: dispatch.creator_orca_session_id === null && dispatch.creator_handle !== null
  }
}

export type ActingMail = {
  sender: OrchestrationCallerIdentity
  /** The declared sender; a background-wake name here marks a job's exit wake. */
  from?: string
  /** Set when the mail came from an agent on a paired computer, or over a paired device's connection;
   *  `cardless` when that computer left no card for it in the asking chat. */
  pairedSender?: PairedSender & { cardless?: true }
  pairedDevice?: boolean
  params?: { type?: string }
  /** Whom a paired computer's sending turn acts for, beside this sender's own. */
  carriedAskers?: readonly BotRequestAsker[]
  /** Whom that turn is for. */
  carriedIsFor?: readonly BotRequestAsker[]
  /** Sent by a teammate's Orca over the share of the bot it reaches: it is their ask, never the
   *  owner's, and lands in their Home. */
  teammate?: { accountId: string }
  /** Pulled from the host of an agent shared with this account: its owner's ask, never this one's. */
  sharedBy?: ReturnType<typeof botShareAskerOf>
}

/** Who the sender acts for; null for a bot's own worker, or its background job, mailing its own chat:
 *  that is ordinary mail. */
export async function readActingSender(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  callerSessionId: string | undefined,
  mail: ActingMail,
  /** Null for a bot on another computer: its mail is never a bot's own chat here. */
  receiving: ReceivingBot | null
): Promise<ActingSender | null> {
  const asker =
    mail.sharedBy ??
    (mail.teammate && receiving && botShareAskerOf(receiving.bot, mail.teammate.accountId))
  if (asker) {
    // Their computer's owner is the teammate, so the owner it carries is them, never this one.
    const asTeammate = (entry: BotRequestAsker) => (entry.kind === 'owner' ? asker : entry)
    const carried = mail.carriedAskers?.map(asTeammate)
    const isFor = mail.carriedIsFor?.map(asTeammate)
    const people = [asker]
    const turn = {
      ...OWNER_TURN,
      askers: people,
      askedBy: people,
      isFor: { people, asked: people }
    }
    return {
      sessionId: null,
      bot: null,
      turn: withCarriedAskers(turn, carried, isFor),
      conversation: null
    }
  }
  if (
    receiving &&
    isOwnBackgroundWake(mail, receiving, callerSessionId) &&
    // A helper with no identity: not a bot's worker, which mails as that bot.
    (callerSessionId ||
      (runtime.parts.bots.records.enabled() && !creatorSession(db, mail.sender).dispatchId))
  ) {
    return null
  }
  const read = await readOwnActingSender(runtime, db, callerSessionId, mail.sender, receiving)
  return (
    read && { ...read, turn: withCarriedAskers(read.turn, mail.carriedAskers, mail.carriedIsFor) }
  )
}

async function readOwnActingSender(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  callerSessionId: string | undefined,
  sender: OrchestrationCallerIdentity,
  receiving: ReceivingBot | null
): Promise<ActingSender | null> {
  const creator = creatorSession(db, sender)
  if (creator.dispatchId) {
    const creatorBot = creator.sessionId
      ? botOfSession(runtime.parts.bots.records, creator.sessionId)
      : null
    // Its own chat (or the Run it coordinates) is ordinary mail; the bot's other chats are other agents.
    if (
      receiving &&
      creatorBot?.id === receiving.bot.id &&
      receiving.via === 'address' &&
      receiving.chat &&
      !toOtherChat(receiving, creator.sessionId)
    ) {
      return null
    }
    if (creatorBot && creator.sessionId) {
      if (receiving && isBotGroupMemberSession(creator.sessionId)) {
        return refuse(BOT_REQUEST_GROUP_WORKER_REFUSAL)
      }
      const read = await readBotTurn(runtime, db, creator.sessionId)
      const stamp = db.dispatches.getDispatchContextById(creator.dispatchId)?.acts_for
      const actsFor = stamp ? stampedActsFor(stamp) : read.actsFor
      return {
        sessionId: creator.sessionId,
        bot: creatorBot,
        turn: { ...OWNER_TURN, askers: actsFor, askedBy: actsFor, reportFor: actsFor },
        conversation: read.conversation,
        triggeredBy: read.triggeredBy,
        worker: creator.dispatchId,
        dispatchId: creator.dispatchId
      }
    }
    // The owner's own orchestration; a worker whose starter Orca can't name is no one's.
    const known = creator.sessionId !== null || creator.terminalCreated
    return {
      sessionId: null,
      bot: null,
      turn: known
        ? OWNER_TURN
        : { ...OWNER_TURN, askers: [{ kind: 'unknown' }], askedBy: [{ kind: 'unknown' }] },
      conversation: null,
      dispatchId: creator.dispatchId
    }
  }
  if (!callerSessionId) {
    return { sessionId: null, bot: null, turn: OWNER_TURN, conversation: null, sessionless: true }
  }
  const bot = botOfSession(runtime.parts.bots.records, callerSessionId)
  const { turn, conversation, triggeredBy } = await readBotTurn(runtime, db, callerSessionId)
  // The owner's own chat is the owner's; its turn still names the request, for dedupe and its chain.
  return bot
    ? { sessionId: callerSessionId, bot, turn, conversation, triggeredBy }
    : {
        sessionId: callerSessionId,
        bot: null,
        turn: { ...OWNER_TURN, rootItemId: turn.rootItemId },
        conversation: null
      }
}
