/** Mail that reaches a bot from outside it: by `bot:<name|id>`, its session's address, or the Run its
 * chat coordinates. Orca resolves the receiving bot first, then reads who the sending turn is for from
 * its own record, never the model's. */

import type { AutomationRunMessage } from '../../../../../../shared/automations/automation-run-message'
import type { Bot } from '../../../../../../shared/bot-types'
import { automationPlace } from './bot-automation-place'
import { botOfAddress, parseBotAddress } from '../../../../../../shared/bot-roster'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { requireStructuredHost } from '../../../../../bots/bot-chat-session'
import { readBotConversationActsFor } from '../../../../../bots/bot-conversation-acts-for'
import {
  readBotActingTurn,
  type BotActingTurn,
  type BotRequestConversation
} from '../../../../../bots/bot-request-asker'
import { readNewestBotActingTurn } from '../../../../../bots/bot-acting-turn-read'
import { withCarriedAskers } from '../../../../../bots/bot-request-askers-of'
import type {
  AutomationTriggeredBy,
  BotRequestAsker
} from '../../../../../../shared/bots/bot-acts-for'
import { botRequestActsFor } from './bot-request-record'
import { readFirstMessageActsFor } from './bot-first-message-acts-for'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  BOT_REQUEST_GROUP_WORKER_REFUSAL,
  botNotFound,
  type BotRequestRefusal
} from '../../../../../bots/bot-request-policy'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { mayNameSession, readSessionRecipient } from './session-recipient'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isBackgroundWakeSender } from '../../../../../../shared/orchestration/mailbox/background-wake-sender'
import type { PairedSender } from '../../../../../../shared/orchestration/mailbox/paired-sender-name'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'

/** `chat` is the chat an address names; null when the bot is named, which reaches its Home Chat.
 *  `newChat`: sent with `--chat new`, so it lands in a chat the bot starts for it. */
export type ReceivingBot = {
  bot: Bot
  via: 'alias' | 'address'
  chat: OrcaSessionId | null
  newChat?: boolean
}

/** Whether mail to `receiving` lands in a chat other than the sending one: a new chat always does, and
 *  the bot's name lands in its Home Chat (made on first use). The /clear root names each chat. */
export function toOtherChat(receiving: ReceivingBot, senderSessionId: string | null): boolean {
  if (!senderSessionId || !isOrcaSessionId(senderSessionId)) {
    return false
  }
  if (receiving.newChat) {
    return true
  }
  const home = receiving.via === 'alias' ? receiving.bot.chatSessionId : null
  const chat = receiving.chat ?? home
  if (!chat || !isOrcaSessionId(chat)) {
    return receiving.via === 'alias'
  }
  return canonicalOrcaSessionId(chat) !== canonicalOrcaSessionId(senderSessionId)
}

/** A background job's exit wake to its own chat is that chat's mail, not a request: sent as the chat
 *  (bound to its own chat), or by a local helper with no identity, to an unpaused bot's chat by address. */
function isOwnBackgroundWake(
  { from, pairedSender }: ActingMail,
  receiving: ReceivingBot,
  callerSessionId: string | undefined
): boolean {
  if (!isBackgroundWakeSender(from) || receiving.via !== 'address' || receiving.newChat) {
    return false
  }
  return callerSessionId
    ? receiving.chat !== null && !toOtherChat(receiving, callerSessionId)
    : !pairedSender && !receiving.bot.paused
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
  const bots = runtime.bots.list()
  if (name !== null) {
    const bot = botOfAddress(bots, name)
    // Mail another computer sent here with --on: it chose this computer, and our --on names mean nothing there.
    const paired = fromPairedComputer ? undefined : runtime.pairedBotRosters.lastRead()
    return bot
      ? { kind: 'bot', receiving: { bot, via: 'alias', chat: null } }
      : refuse(botNotFound(name, bots, paired))
  }
  if (bots.length === 0) {
    return { kind: 'none' }
  }
  if (to.startsWith('run:')) {
    const runId = to.slice('run:'.length)
    const member =
      db.getActiveDispatchForIdentity(sender.address, sender.paneKey ?? undefined)?.run_id === runId
    const run = member ? undefined : db.getRun(runId)
    const coordinator = run ? currentRunCoordinatorOrcaSessionId(run) : null
    const bot = coordinator ? botOfSession(runtime.bots, coordinator) : null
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
  return botAddressReach(runtime, runtime.getOrchestrationDb(), to, sender).kind !== 'none'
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
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  // A bot is only ever a chat, so a terminal agent here reaches no bot.
  const session = readSessionRecipient(to, readAgentSessionRecordStore(), null)
  const sessionId = session && 'sessionId' in session ? session.sessionId : null
  const bot = sessionId ? botOfSession(runtime.bots, sessionId) : null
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
  let dispatch = db.getActiveDispatchForIdentity(sender.address, sender.paneKey ?? undefined)
  if (!dispatch) {
    return { sessionId: null, dispatchId: null, terminalCreated: false }
  }
  const dispatchId = dispatch.id
  for (let hop = 0; hop < MAX_CREATOR_HOPS && dispatch.creator_dispatch_id; hop += 1) {
    const creator = db.getDispatchContextById(dispatch.creator_dispatch_id)
    if (!creator) {
      break
    }
    dispatch = creator
  }
  return {
    sessionId: dispatch.creator_orca_session_id,
    dispatchId,
    terminalCreated: dispatch.creator_orca_session_id === null && dispatch.creator_handle !== null
  }
}

// Every source's conversation id starts with its workspace (the cloud's botConversationId).
export function workspaceOf(externalId: string): string | null {
  return externalId.split(':')[0] || null
}

export type ActingMail = {
  sender: OrchestrationCallerIdentity
  /** The declared sender; a background-wake name here marks a job's exit wake. */
  from?: string
  /** Set when the mail came from an agent on a paired computer. */
  pairedSender?: PairedSender
  /** Whom a paired computer's sending turn acts for, beside this sender's own. */
  carriedAskers?: readonly BotRequestAsker[]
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
  if (
    receiving &&
    runtime.bots.enabled() &&
    isOwnBackgroundWake(mail, receiving, callerSessionId)
  ) {
    return null
  }
  const read = await readOwnActingSender(runtime, db, callerSessionId, mail.sender, receiving)
  return read && { ...read, turn: withCarriedAskers(read.turn, mail.carriedAskers) }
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
    const creatorBot = creator.sessionId ? botOfSession(runtime.bots, creator.sessionId) : null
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
      return {
        sessionId: creator.sessionId,
        bot: creatorBot,
        turn: { ...OWNER_TURN, askers: read.actsFor, askedBy: read.actsFor },
        conversation: read.conversation,
        triggeredBy: read.triggeredBy,
        worker: creator.dispatchId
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
      conversation: null
    }
  }
  if (!callerSessionId) {
    return { sessionId: null, bot: null, turn: OWNER_TURN, conversation: null }
  }
  const bot = botOfSession(runtime.bots, callerSessionId)
  const read = await readBotTurn(runtime, db, callerSessionId)
  // The owner's own chat is the owner's; its turn still names the request, for dedupe and its chain.
  return bot
    ? {
        sessionId: callerSessionId,
        bot,
        turn: read.turn,
        conversation: read.conversation,
        triggeredBy: read.triggeredBy
      }
    : {
        sessionId: callerSessionId,
        bot: null,
        turn: { ...OWNER_TURN, rootItemId: read.turn.rootItemId },
        conversation: null
      }
}

/** What a bot's chat is doing now: who its running turn is for, and the conversation it answers.
 *  With `opening`, the turn that message is about to open, read from it alone, not the journal. */
export async function readBotTurn(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  opening?: AgentJournalMessageItem
): Promise<{
  turn: BotActingTurn
  conversation: BotRequestConversation | null
  /** Whom the conversation acts for, and what started it when an automation did. */
  actsFor: BotRequestAsker[]
  triggeredBy: AutomationTriggeredBy | null
}> {
  const key = runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(sessionId))?.key
  const conversation = key ? { source: key.source, externalId: key.externalId } : null
  const workspaceId = conversation ? workspaceOf(conversation.externalId) : null
  const host = await requireStructuredHost(runtime)
  const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  let recorded = readBotConversationActsFor(runtime, root)
  if (!recorded) {
    // Conversations from before Orca recorded this, and ones a person opened: their first message
    // says, and is kept as the record.
    const first = await readFirstMessageActsFor(db, host.journalReads(root), workspaceId)
    if (first) {
      db.recordBotConversationActsFor(root, { actsFor: first })
      recorded = { actsFor: first }
    }
  }
  const actsFor = recorded?.actsFor ?? [{ kind: 'unknown' as const }]
  const lookups = {
    isBotRequest: (messageId: string) => db.getBotRequest(messageId) !== undefined,
    botRequestActsFor: (messageId: string) => botRequestActsFor(db, messageId),
    conversationActsFor: actsFor,
    automationPlace: (run?: AutomationRunMessage) =>
      automationPlace(runtime, sessionId, run, conversation),
    conversationWorkspaceId: workspaceId
  }
  const turn = opening
    ? readBotActingTurn([openingItem(opening)], lookups, [])
    : await readNewestBotActingTurn(await host.journalReads(sessionId), lookups)
  // The prompt that opened the turn names its event; a conversation an automation or request started keeps it.
  const triggeredBy = turn.triggeredBy ?? recorded?.triggeredBy ?? null
  return { turn, conversation, actsFor, triggeredBy }
}

/** A message not yet in the journal, as the one row of the turn it opens. */
function openingItem(body: AgentJournalMessageItem): AgentJournalRenderItem {
  return { itemId: 'opening', revision: 1, sequence: 0, observedAt: 0, body }
}
