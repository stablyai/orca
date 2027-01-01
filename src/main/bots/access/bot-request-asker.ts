// Who a bot's running turn acts for: whom its conversation acts for (recorded when it started), and any
// person the cloud stamped on a message the turn took, or another bot's request. Never the model's say-so.
import type { AutomationRunMessage } from '#shared/automations/automation-run-message'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorSource, SlackPlace } from '#shared/connectors/external-conversation-link'
import {
  actsForOwner,
  distinctAskers,
  type AutomationTriggeredBy,
  type BotRequestAsker
} from '#shared/bots/access/bot-acts-for'
import { isOrcasContinue } from '../turns/bot-orcas-continue'
import { isOrcasOwnMessage, personSendsOf } from '../turns/bot-typed-in-orca'
import type { Bot } from '#shared/bot-types'
import { isRootTurnRecord, isRootUserMessage, turnMessages } from '../turns/bot-turn-messages'
import {
  isPersonsMessage,
  readTurnWindow,
  reportIsFor,
  teammatesIn,
  turnWriters
} from '../turns/bot-turn-window'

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
  /** Whom the turn is for (`turnIsFor` in bot-turn-window.ts): the person who opened it, or everyone its opening
   *  request or message acts for and its chat's people; whoever joins later changes nothing. `notOwner`: one of them is
   *  not the owner, though Orca can't name them. `asked`: whom the opening alone is for, nobody
   *  where Orca keeps no record of who asked. */
  isFor?: {
    people: readonly BotRequestAsker[]
    asked: readonly BotRequestAsker[]
    notOwner?: true
  }
  /** The turn Orca's continue goes on with after a restart or a usage limit: this one is for the same.
   *  Its `readBack`: a worker's report woke the chat in between. */
  goesOn?: BotActingTurn
  /** Whose turn it is, for every check on what they may have the bot do (`turnWriters`): everyone who
   *  wrote in it and in those Orca goes on with, whoever's chat it is. A worker's report counts as whom
   *  the work is for, an automation as whom it was made for. Someone unknown wherever Orca can't tell. */
  wrote?: readonly BotRequestAsker[]
  /** People wrote every one of those messages themselves: none is mail, an automation's or another bot's. */
  onlyPeopleWrote?: boolean
  /** Everyone but the owner whose mail joined a turn that goes on with an earlier one, however often: it
   *  never acts for the owner alone. `joinedWork`: by mail that is no request, so its work is theirs too. */
  joined?: readonly BotRequestAsker[]
  joinedWork?: readonly BotRequestAsker[]
  /** Who asked the messages this turn's carried in, beside `askedBy`; for a turn Orca's own continue
   *  opened, whoever wrote in the one it goes on with too. */
  carried?: BotRequestAsker[]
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
  /** People typed every message this turn took, in Orca, as only a person's request needs. */
  typedByPerson?: true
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
  /** Whom the work whose mail opened the newest turn is for, by Orca's record of each: a task handed to
   *  this chat, or its workers' reports. */
  reportFor?: BotRequestAsker[]
  /** Mail Orca can't tell whom it is for opened the newest turn. */
  nobodysMail?: true
  /** Who did the event behind the automation prompt that opened the turn, for the record only. */
  triggeredBy?: AutomationTriggeredBy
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
  /** Whom a Dispatch handed to this chat is for; null when its record can't say. */
  taskIsFor?: (dispatchId: string) => BotRequestAsker[] | null
  /** Whom the worker that sent a mail was started for; null for anyone else's mail. */
  workerMailIsFor?: (messageId: string) => BotRequestAsker[] | null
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
  /** The agent has a team, so a turn Orca continued reads whom it goes on for. */
  onTeam?: boolean
}

/** The people Orca recorded on a bot request: whom the chain acts for, who asked at its start, and
 *  the event that started the chain when one did. */
export type BotRequestActsFor = {
  askers: BotRequestAsker[]
  askedBy?: BotRequestAsker[]
  /** Whom the sending turn's work is for (`turnsWorkIsFor`); absent on requests from before it. */
  isFor?: BotRequestAsker[]
  origin?: AutomationTriggeredBy
  /** A handoff's place only. */
  originPlace?: BotWakingPlace
  /** Status mail: no job, so it never makes a turn's place ambiguous. */
  wantsNothing?: true
}

/** Each turn's messages, newest turn first: the one that opened it and those steered into it. A
 *  message still queued belongs to no turn yet. A host that keeps no turn rows gives each its own.
 *  The opener is the chat's own anchor: a turn names a sent message by the provider's id for it. */
function turnWindows(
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
  let newest: BotActingTurn | undefined
  let continues = true
  let reported = false
  let reportFor: Pick<BotActingTurn, 'reportFor' | 'nobodysMail'> | undefined
  const wrote: BotRequestAsker[] = []
  let onlyPeopleWrote = true
  let goesBack = true
  const joined: BotRequestAsker[] = []
  const joinedWork: BotRequestAsker[] = []
  for (const [index, window] of turnWindows(items, submissions, newestTurns).entries()) {
    const [opening] = window
    const wentOn = opening !== undefined && isOrcasContinue(opening, sends)
    const turn = readTurnWindow(window, index, lookups, sends)
    const report = turn || !opening ? undefined : reportIsFor(window, lookups)
    // On a team's bot, Orca's own words and mail for nobody known may go on with what was before.
    const mayGoOn =
      wentOn ||
      (lookups.onTeam === true &&
        (turn ? opening !== undefined && isOrcasOwnMessage(opening.body) : !report?.reportFor))
    if (goesBack) {
      const theirs = wentOn ? window.slice(1) : window
      wrote.push(...(opening ? turnWriters(theirs, lookups) : [{ kind: 'unknown' as const }]))
      onlyPeopleWrote &&= theirs.every(isPersonsMessage)
      goesBack = mayGoOn
    }
    if (!turn) {
      reported ||= !newest || opening !== undefined
      reportFor ??= report
      continue
    }
    const { readBack: _older, ...before } = turn
    newest = newest
      ? {
          ...newest,
          ...(continues
            ? {
                goesOn: {
                  ...before,
                  ...(reported ? { readBack: true as const } : {}),
                  ...reportFor
                }
              }
            : {}),
          ...(lookups.onTeam
            ? { carried: [...(newest.carried ?? []), ...turn.askedBy, ...(turn.carried ?? [])] }
            : {}),
          ...(lookups.onTeam && turn.typedByUnnamed ? { typedByUnnamed: true as const } : {})
        }
      : { ...turn, ...reportFor, joined, joinedWork }
    continues &&= wentOn
    if (continues) {
      joinedWork.push(...window.flatMap((item) => teammatesIn(item, lookups)))
      const asked = turn.requestIds.length > 0 ? turn.askers : []
      joined.push(...joinedWork, ...asked.filter((one) => !actsForOwner([one])))
    }
    if (!continues && !mayGoOn) {
      return { ...newest, wrote, onlyPeopleWrote }
    }
  }
  if (newestTurns !== null) {
    return null
  }
  if (newest) {
    // Only Orca's own continues followed the mail, as after /clear.
    return continues && reportFor?.reportFor
      ? { ...newest, wrote, onlyPeopleWrote, goesOn: undefined, ...reportFor }
      : { ...newest, wrote, onlyPeopleWrote }
  }
  // No message has opened a turn: the turn acts for the conversation.
  return {
    rootItemId: null,
    wrote,
    onlyPeopleWrote,
    ...reportFor,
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
  turn: Pick<
    BotActingTurn,
    'askers' | 'typedByOwner' | 'typedByAnother' | 'goesOn' | 'reportFor' | 'joined'
  >
): boolean {
  if (turn.joined?.length) {
    return false
  }
  const { reportFor } = turn.goesOn ?? turn
  if (reportFor) {
    return actsForOwner(reportFor)
  }
  return (
    turn.typedByAnother !== true &&
    (turn.typedByOwner === true || actsForOwner(turn.askers)) &&
    (!turn.goesOn || turnActsForOwner(turn.goesOn))
  )
}
