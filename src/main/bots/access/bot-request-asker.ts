// Who a bot's running turn acts for: whom its conversation acts for (recorded when it started), and any
// person the cloud stamped on a message the turn took, or another bot's request. Never the model's say-so.
import type { AutomationRunMessage } from '../../../shared/automations/automation-run-message'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  ConnectorSource,
  SlackPlace
} from '../../../shared/connectors/external-conversation-link'
import {
  actsForOwner,
  distinctAskers,
  type AutomationTriggeredBy,
  type BotRequestAsker
} from '../../../shared/bots/bot-acts-for'
import { personSendsOf } from '../bot-typed-in-orca'
import type { Bot } from '../../../shared/bot-types'
import { isRootTurnRecord, isRootUserMessage, turnMessages } from '../bot-turn-messages'
import { readTurnWindow } from '../bot-turn-window'
import type { BotTurnOpenedBy } from '../bot-turn-opener'

/** The conversation a request came in, as Orca Cloud names it. */
export type BotRequestConversation = {
  source: ConnectorSource
  externalId: string
  slackPlace?: SlackPlace
}

/** Where the turn's message was asked: an issue key, owner/repo#N or Slack channel id, with a link
 *  to the message when the source gave one. */
export type BotWakingPlace = {
  source: ConnectorSource
  placeId: string
  url?: string
  /** The message itself as an action ref, from the cloud; a reaction goes on it. */
  messageRef?: string
  /** An automation's event whose run posts its results somewhere else (none, its Chat, another
   *  channel): the owner wants them there, so it is not where the turn's work started. */
  resultsElsewhere?: true
}

/** What the running turn acts for. */
export type BotActingTurn = {
  /** The message this turn answers: the person's, or the bot request it was woken by. */
  rootItemId: string | null
  /** The turn record that was newest when this was read: the turn running a send, never a later one. */
  turnItemId?: string
  askers: BotRequestAsker[]
  /** Who asked this turn: its stamped people, or the owner for a message typed in Orca. Labels and
   *  answer routes read this; every check reads askers. */
  askedBy: BotRequestAsker[]
  /** The text of the person's message, for the record. */
  request: string | null
  /** A bot request the turn was woken by: a request it sends continues that request's chain. */
  actingOnRequestId: string | null
  /** Every bot request the turn took, the first being actingOnRequestId. */
  requestIds: string[]
  /** Where the message that opened the turn was asked; null for the owner's own or a bot request. */
  wokenAt: BotWakingPlace | null
  /** The owner typed every message this turn took at the host's own window: it acts for the owner,
   *  whomever its conversation acts for. */
  typedByOwner?: true
  /** A paired device Orca can't place as the owner typed a message this turn took: it never acts
   *  for the owner, though its conversation does (Home Chat, a chat the owner started). */
  typedByAnother?: true
  /** One of those devices is no teammate's the agent is shared with either, so its typist is in no list. */
  typedByUnnamed?: true
  /** An agent's orca CLI sent a message this turn took: nobody typed it, though it acts as its chat. */
  sentByAgentCli?: true
  /** An automation's run opened it: it acts for the owner, whomever its conversation acts for. */
  automationRun?: true
  /** Its newest turn only a worker's report opened, so this is the earlier turn it read back to. */
  readBack?: true
  /** Who did the event behind the automation prompt that opened the turn, for the record only. */
  triggeredBy?: AutomationTriggeredBy
  /** Who or what sent the message that opened the turn (bot-turn-opener.ts). */
  openedBy?: BotTurnOpenedBy
  /** When the message that opened the turn arrived (its row's observedAt). */
  openedAt?: number
  /** The owner's own words that opened the turn (bot-request-chain.ts reads them as the request's):
   *  a message Orca's record shows the owner typed at the host's own window. Never a paired device's
   *  or anyone else's text, an automation's prompt or event, or Orca's own prompt. */
  ownerRequest?: string
  /** The message that opened the turn when rootItemId is a bot request steered in after it: the
   *  turn's chain is keyed by the opener's id, so the request never moves it. */
  openedItemId?: string
  /** The room operation that delivered the message opening the turn (bot-turn-continuation.ts). */
  openerOperationId?: string
  /** Orca's item mail that woke the turns read back past to reach this one (bot-turn-continuation.ts). */
  itemMailIds?: string[]
  /** Set when Orca's own continue after a restart or a usage limit opened the turn: the turn it
   *  resumes, read from the rows before it, or null when none is readable. */
  resumes?: BotActingTurn | null
  /** Orca's own send opened the turn (bot-turn-continuation.ts): a continue among them may resume a
   *  turn only a read past the newest one holds. */
  openedByOrca?: true
  /** The event this turn acts on, as the host recorded it: its automation prompt's, or the one the
   *  waking request carries. A request the turn sends carries it on, its text marked as content. */
  origin?: AutomationTriggeredBy
  /** The thread, issue or pull request this turn's work started in: where it was woken, or the one
   *  its waking request carries. Its requests carry it on and `bot item add` links it. */
  originPlace?: BotWakingPlace
}

export type BotActingTurnLookups = {
  /** The bot requests a mail stands for, by Orca's records (`requestIdsOfMail`); none for other mail. */
  requestIdsOf: (messageId: string) => readonly string[]
  /** Whom an admitted bot request acts for, from Orca's record of it; null when unreadable. */
  botRequestActsFor: (messageId: string) => BotRequestActsFor | null
  /** Whom the conversation acts for, as Orca recorded it when the conversation started. */
  conversationActsFor: readonly BotRequestAsker[]
  /** The thread, issue or pull request an automation run's event happened on: the run the prompt
   *  records, when it records one. */
  automationPlace?: (run?: AutomationRunMessage) => BotWakingPlace | null
  /** The workspace of the conversation this session answers, from its link. */
  conversationWorkspaceId: string | null
  /** A teammate's name by account id, for a run made for them; trust reads only the id. */
  personName?: (accountId: string) => string | null
  /** The shared agent whose chat this is, for who typed a message (`botMessageTypist`). */
  bot?: Pick<Bot, 'shares'> | null
}

/** The people Orca recorded on a bot request: whom the chain acts for, who asked at its start, and
 *  the event that started the chain when one did. */
export type BotRequestActsFor = {
  askers: BotRequestAsker[]
  askedBy?: BotRequestAsker[]
  origin?: AutomationTriggeredBy
  /** A handoff's place only. */
  originPlace?: BotWakingPlace
  /** Status mail: no job, so it never makes a turn's place ambiguous. */
  wantsNothing?: true
}

/** Each turn's messages, newest turn first: the one that opened it and those steered into it. A
 *  message still queued belongs to no turn yet. A host that keeps no turn rows gives each its own.
 *  The opener is the chat's own anchor: a turn names a sent message by the provider's id for it. */
export function turnWindows(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  newestTurns: number | null
): AgentJournalRenderItem[][] {
  // Of a bounded read, only the turns from its newest `newestTurns` root turn records on.
  const records = items.flatMap((item, index) => (isRootTurnRecord(item) ? [index] : []))
  const floor = newestTurns === null ? 0 : (records.at(-newestTurns) ?? 0)
  const turns = records.filter((index) => index >= floor).map((index) => items[index]!)
  if (turns.length === 0) {
    return newestTurns === null
      ? items
          .filter(isRootUserMessage)
          .map((message) => [message])
          .toReversed()
      : []
  }
  // A turn with no message stays as an empty window, so the first window is always the newest turn.
  return turnMessages(items, submissions, turns.toReversed())
}

/**
 * The latest turn's askers: whom the conversation acts for, and every person stamped on the messages it
 * took, so a mixed turn is held to the least trusted. A turn woken only by agent mail (a worker's report)
 * reads the turn before it; it never reads a live automation run.
 */
export function readBotActingTurn(
  items: readonly AgentJournalRenderItem[],
  lookups: BotActingTurnLookups,
  submissions: readonly AgentJournalSubmission[] = []
): BotActingTurn {
  return readBotActingTurnWithin(items, lookups, submissions, null)!
}

/** `readBotActingTurn` over a conversation's newest `newestTurns` root turn records and the rows that
 *  place them; null when none of those turns decides it, so the reader widens. Null turns: all. */
export function readBotActingTurnWithin(
  items: readonly AgentJournalRenderItem[],
  lookups: BotActingTurnLookups,
  submissions: readonly AgentJournalSubmission[],
  newestTurns: number | null
): BotActingTurn | null {
  // One index of the read's sends, built only when a message needs it.
  const sends = personSendsOf(submissions)
  // A turn only worker mail woke reads an older turn's askers, never its place: its work is no thread's.
  for (const [index, window] of turnWindows(items, submissions, newestTurns).entries()) {
    const turn = readTurnWindow(window, index, lookups, sends)
    if (turn) {
      return turn
    }
  }
  if (newestTurns !== null) {
    return null
  }
  // No message has opened a turn: the turn acts for the conversation.
  return {
    rootItemId: null,
    askers: distinctAskers(lookups.conversationActsFor),
    askedBy: distinctAskers(lookups.conversationActsFor),
    request: null,
    actingOnRequestId: null,
    requestIds: [],
    wokenAt: null
  }
}

/** Whether the turn acts for the owner: the owner typed it at the host's window, or everyone it acts
 *  for is the owner and no paired device Orca can't place as the owner typed in it. Every Slack
 *  action's turnFor and the "asked by" line on owner writes read this. */
export function turnActsForOwner(
  turn: Pick<BotActingTurn, 'askers' | 'typedByOwner' | 'typedByAnother'>
): boolean {
  return turn.typedByAnother !== true && (turn.typedByOwner === true || actsForOwner(turn.askers))
}
