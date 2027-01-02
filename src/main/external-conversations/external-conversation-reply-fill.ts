import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import {
  JOURNAL_CONNECTOR_REPLY_PROSE_BYTES,
  type JournalConnectorReplyFill,
  type JournalConnectorReplyKey,
  type JournalConnectorReplyReadOptions,
  type JournalConnectorReplyRow
} from '#shared/agent-session/journal/journal-connector-reply'
import {
  connectorReplyConversationKey,
  connectorReplyTurnOutcome,
  type ConnectorReplyStamp
} from '#shared/agent-session/journal/journal-connector-reply-turn'
import type { ConnectorFailure } from '#shared/connectors/connector-cloud-contract'
import type { ConnectorWorkLink } from '#shared/connectors/connector-work-link-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import type { AgentSessionJournalReads } from '../native-chat/agent-session-journal/journal-reads'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import { isSlackDirectMessage } from '#shared/connectors/slack-direct-message'
import type { EmptyTurnRetry } from './external-conversation-reply-empty-retry'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'

export type EndedTurnReplies = {
  sessionId: string
  turnItemId: string
  /** The deliveries the turn answered, opener first (connectorReplyTurnStamps). */
  stamps: readonly ConnectorReplyStamp[]
  /** The turn's opening message: a continuation fills only the rows its admission claimed. */
  openerItemId?: string
  outcome: AgentJournalTurnOutcome
  /** The cancellation only took a newer message (AgentJournalTurnLifecycle.steered). */
  steered?: true
  prose: string
  /** A bot's newest root prose in the turn: before its last tool call, its answer when no retry asks
   *  again; after it, its last message, all an older build's row read for the quiet marker. */
  earlierProse?: string
  /** A tool call inside the turn may have changed something (toolCallHasSideEffects). */
  toolsRan?: boolean
  bot: boolean
  failure?: ConnectorFailure
  links: ConnectorWorkLink[]
  /** How long the turn ran; absent when its start predates this watch. */
  tookMs?: number
  /** The turn's turn-started `at` as its conversation knows it; absent after a restart. */
  turnStartedAt?: number
  /** When the turn began by this app's clock, for its own post attempts when turnStartedAt is unknown. */
  postsSince?: number
  /** When the turn ended by this app's clock: a post after it is a later turn's. */
  postsUntil?: number
  /** The live turn end's, never boot recovery's: only it may retry an empty turn. */
  live?: true
  /** A Slack leave saved by this live turn. */
  left?: true
  /** An async question card was shown for this turn, so no separate reply text is owed. */
  promptShown?: true
  /** How a retry of the turn is asked (retryAskerOf): absent when the turn gets none. */
  askedBy?: Pick<AgentJournalMessageItem, 'origin' | 'asker' | 'connectorConversation'>
  /** Report turn (no outbox rows) cut by a usage limit: check the same pause path with no rows. */
  reportUsageLimit?: true
  /** Conversations with a live follow-up handed into this turn or a later turn already open. */
  supersededEmpty?: ReadonlySet<string>
  /** Submission/card message ids that are rejected or closed and should not suppress empty turns. */
  nonLiveMessageIds?: ReadonlySet<string>
  /** Submission/card message ids whose request has already begun to run. */
  startedMessageIds?: ReadonlySet<string>
}

/** What a fill did: the conversations its rows cover, and whether a usage-limit pause cut them
 *  for an automatic continue instead, with when it is due, if the app shows a time. */
export type FilledTurn = {
  covered: ReadonlySet<string>
  paused: boolean
  resumesAt?: () => Promise<number | undefined>
}

/** Whether the bot's owner sent the message that admitted a row (its journal body's asker): the
 *  owner proof of an older build's row a continuation claimed, whose own stamps carry none. */
type AskedByOwner = (sessionId: string, messageId: string) => Promise<boolean>

/** AskedByOwner over a chat's journal: the asker of the send that admitted the row, or, for a
 *  queued card's row (whose id is the card's), of the send the card was handed over as. */
export function journalAskedByOwner(
  reads: (
    sessionId: string
  ) => Promise<Pick<AgentSessionJournalReads, 'submissionBody'> | undefined>
): AskedByOwner {
  return async (sessionId, messageId) => {
    const body = await (await reads(sessionId))?.submissionBody(messageId, { family: true })
    return body?.asker?.role === 'owner'
  }
}

/** Fills an ended turn's outbox rows, the first fill winning. */
export type ConversationReplyFill = (turn: EndedTurnReplies) => Promise<FilledTurn>

/** Cuts a usage-limit turn's own rows when its continue is pending; false fills them as failed. */
export type UsageLimitPause = (
  turn: EndedTurnReplies,
  rows: readonly JournalConnectorReplyRow[]
) => Promise<false | { resumesAt?: () => Promise<number | undefined> }>

const keyOf = (account: string, deliveryId: string): string => `${account}\0${deliveryId}`
const groupOf = (row: Pick<JournalConnectorReplyRow, 'account' | 'conversation'>) =>
  JSON.stringify([row.account, row.conversation])
const LEGACY_QUIET_ENDING = /(?:^|\s)[`*_]*NO_REPLY[`*_.!]*\s*$/

type LeftThread = (
  conversation: JournalConnectorReplyRow['conversation'],
  turn: EndedTurnReplies
) => boolean

/** The outbox keys of the deliveries a turn answered, in stamp order, and which the owner asked. */
function stampedKeys(stamps: readonly ConnectorReplyStamp[]) {
  const order = new Map<string, number>()
  const keys: JournalConnectorReplyKey[] = []
  const ownerAsked = new Set<string>()
  for (const stamp of stamps) {
    for (const deliveryId of [stamp.deliveryId, ...(stamp.carried ?? [])]) {
      const key = keyOf(stamp.account, deliveryId)
      if (!order.has(key)) {
        order.set(key, order.size)
        keys.push({ account: stamp.account, deliveryId })
      }
      if (stamp.ownerAsked) {
        ownerAsked.add(key)
      }
    }
  }
  return { order, keys, ownerAsked }
}

/** The delivery that keys each conversation's answer: its group's head. */
function answerKeys(stamps: readonly ConnectorReplyStamp[]): Map<string, string> {
  // The group's head keys its answer: its earliest stamp per conversation, filled or sent or not,
  // so a partial fill or a deleted row never moves the key.
  const answers = new Map<string, string>()
  for (const stamp of stamps) {
    const conversation = groupOf(stamp)
    if (!answers.has(conversation)) {
      answers.set(conversation, stamp.deliveryId)
    }
  }
  return answers
}

/** A row a continuation claimed is that continuation's turn's to fill. */
function claimedHere(row: JournalConnectorReplyRow, turn: EndedTurnReplies): boolean {
  return (
    row.claimMessageId !== undefined &&
    agentJournalSubmissionKey(row.claimMessageId) === turn.openerItemId
  )
}

/** A row this turn's usage-limit cut still owes is its continuation's or its close's to fill. */
function cutHere({ fill, cut }: JournalConnectorReplyRow, turn: EndedTurnReplies): boolean {
  return !fill && cut?.kind === 'usage_limit' && cut.turnId === turn.turnItemId
}

/** For each conversation addressed to the bot directly: whether all its rows were handled without words. */
function directedGroups(
  turn: EndedTurnReplies,
  rows: readonly JournalConnectorReplyRow[],
  leftThread: LeftThread | undefined
): Map<string, boolean> {
  const directed = new Map<string, boolean>()
  if (turn.bot && turn.outcome === 'success') {
    for (const row of rows) {
      if (row.directedSlack) {
        const group = groupOf(row)
        const handled =
          row.acknowledged === true ||
          turn.left === true ||
          turn.promptShown === true ||
          leftThread?.(row.conversation, turn) === true
        directed.set(group, (directed.get(group) ?? true) && handled)
      }
    }
  }
  return directed
}

/** An open request outside this turn that has not begun: a later turn still answers it. */
function isStillOwedLater(
  row: JournalConnectorReplyRow,
  turn: EndedTurnReplies,
  order: ReadonlyMap<string, number>
): boolean {
  return (
    !row.fill &&
    !row.cut &&
    row.claimMessageId === undefined &&
    row.queued &&
    !order.has(keyOf(row.account, row.deliveryId)) &&
    !turn.nonLiveMessageIds?.has(row.messageId) &&
    !turn.startedMessageIds?.has(row.messageId)
  )
}

/** Whether the answer ends in the quiet marker, by the rule its row was admitted under. */
function endsQuiet(turn: EndedTurnReplies, answered: string, legacy: boolean): boolean {
  return (
    turn.bot &&
    turn.outcome === 'success' &&
    (legacy
      ? LEGACY_QUIET_ENDING.test(turn.prose ? (turn.earlierProse ?? turn.prose) : answered)
      : isQuietBotResult(answered))
  )
}

/** A direct request stays quiet only when it was handled; otherwise its asker is told of no answer. */
function directedOutcome(
  outcome: JournalConnectorReplyFill['outcome'],
  handled: boolean | undefined
): JournalConnectorReplyFill['outcome'] {
  return handled === true && (outcome === 'quiet' || outcome === 'no_answer')
    ? 'quiet'
    : handled === false && outcome === 'quiet'
      ? 'no_answer'
      : outcome
}

function staysAcknowledged(
  turn: EndedTurnReplies,
  row: JournalConnectorReplyRow,
  outcome: JournalConnectorReplyFill['outcome'],
  leftThread: LeftThread | undefined
): boolean {
  // A leave stands on its own; an acknowledgement refused before this write does not.
  return (
    outcome === 'quiet' &&
    row.directedSlack === true &&
    row.acknowledged === true &&
    turn.left !== true &&
    leftThread?.(row.conversation, turn) !== true
  )
}

function rowFill(
  turn: EndedTurnReplies,
  row: JournalConnectorReplyRow,
  answer: Pick<JournalConnectorReplyFill, 'outcome' | 'prose' | 'answerDeliveryId'> & {
    acknowledged: boolean
  }
): JournalConnectorReplyFill {
  const { outcome, prose, answerDeliveryId, acknowledged } = answer
  return {
    account: row.account,
    deliveryId: row.deliveryId,
    ...(claimedHere(row, turn) ? { expect: { claimMessageId: row.claimMessageId! } } : {}),
    outcome,
    answerDeliveryId,
    turnItemId: turn.turnItemId,
    ...(prose ? { prose: capAnswer(prose, JOURNAL_CONNECTOR_REPLY_PROSE_BYTES) } : {}),
    ...(outcome === 'failed' && turn.failure ? { failure: turn.failure } : {}),
    ...(turn.links.length > 0 ? { links: turn.links } : {}),
    ...(outcome === 'answered' && turn.tookMs !== undefined ? { tookMs: turn.tookMs } : {}),
    // Kept for an acknowledged quiet too: the write turns it into a notice if that was released.
    ...((outcome === 'no_answer' || acknowledged) && (turn.toolsRan || row.retryToolsRan)
      ? { toolsRan: true as const }
      : {}),
    ...(turn.turnStartedAt === undefined ? {} : { turnStartedAt: turn.turnStartedAt }),
    ...(acknowledged ? { acknowledged: true as const } : {})
  }
}

/**
 * Takes the session's rows the turn's stamps name and fills the unfilled ones. Returns the
 * conversations (external ids) those rows cover: their answer goes through the outbox, never the
 * legacy turn end.
 */
type ReplyFillJournal = Omit<ConnectorReplyJournal, 'read'> & {
  read(
    sessionId?: string,
    options?: JournalConnectorReplyReadOptions
  ): Promise<JournalConnectorReplyRow[]>
}

export function conversationReplyFill(
  journal: () => ReplyFillJournal | null,
  filled: () => void,
  pause?: UsageLimitPause,
  askedByOwner?: AskedByOwner,
  retry?: EmptyTurnRetry,
  leftThread?: LeftThread
): ConversationReplyFill {
  return async (turn) => {
    if (turn.stamps.length === 0) {
      const cut = turn.reportUsageLimit && turn.outcome === 'failure'
      const paused = cut && (await pause?.(turn, []))
      return { covered: new Set(), paused: Boolean(paused), ...(paused || undefined) }
    }
    const store = journal()
    if (!store) {
      return { covered: new Set(), paused: false }
    }
    const { order, keys, ownerAsked } = stampedKeys(turn.stamps)
    const rows = (await store.read(turn.sessionId, { keys }))
      .filter((row) => order.has(keyOf(row.account, row.deliveryId)))
      .sort(
        (a, b) =>
          (order.get(keyOf(a.account, a.deliveryId)) ?? 0) -
          (order.get(keyOf(b.account, b.deliveryId)) ?? 0)
      )
    const answers = answerKeys(turn.stamps)
    const covered = new Set(rows.map((row) => row.conversation.externalId))
    const own = rows.filter(
      (row) =>
        !row.fill && (claimedHere(row, turn) || (row.claimMessageId === undefined && !row.cut))
    )
    if (own.some((row) => retry?.sending(row))) {
      return { covered, paused: false }
    }
    const limited = turn.failure?.category === 'usage_limit'
    const continuation = own.some((row) => row.cut?.kind === 'usage_limit')
    const paused =
      turn.outcome === 'failure' && (limited || continuation)
        ? own.length > 0
          ? await pause?.(turn, own)
          : // Recovery recorded this turn's pause first.
            rows.some((row) => cutHere(row, turn) && row.claimMessageId === undefined) && {}
        : false
    if (paused) {
      return { covered, paused: true, ...(limited ? paused : {}) }
    }
    const directed = directedGroups(turn, rows, leftThread)
    const superseded = new Set(turn.supersededEmpty)
    const isSuperseded = (row: JournalConnectorReplyRow) =>
      superseded.has(connectorReplyConversationKey(row.account, row.conversation))
    const mayYield =
      turn.outcome === 'cancellation'
        ? turn.steered === true
        : turn.outcome === 'success' && !turn.prose.trim()
    if (mayYield && own.some((row) => !isSuperseded(row))) {
      const open = await store.read(turn.sessionId, { unfilledOnly: true })
      for (const row of open) {
        if (isStillOwedLater(row, turn, order)) {
          superseded.add(connectorReplyConversationKey(row.account, row.conversation))
        }
      }
    }
    const owed = own.some((row) => directed.get(groupOf(row)) === false)
    const noAnswer =
      isQuietBotResult(turn.prose) ||
      (!turn.prose.trim() && (!turn.earlierProse?.trim() || isQuietBotResult(turn.earlierProse)))
    const acknowledgement = noAnswer && owed
    const alreadyAcknowledged = own.some((row) => directed.get(groupOf(row)) === true)
    const retryable = !own.some(isSuperseded)
    if (
      !alreadyAcknowledged &&
      retryable &&
      (await retry?.hold(turn, own, acknowledgement, owed))
    ) {
      return { covered, paused: false }
    }
    // No retry asks again: words before the last tool answer, except where the chat posted its own,
    // and never for a row already retried: an empty retry closes with the no-answer line.
    const answeredIn = (row: JournalConnectorReplyRow): EndedTurnReplies =>
      turn.prose ||
      !turn.earlierProse ||
      row.emptyRetried === true ||
      directed.get(groupOf(row)) === true ||
      (!directed.has(groupOf(row)) && retry?.posted(turn, row.conversation.externalId))
        ? turn
        : { ...turn, prose: turn.earlierProse }
    // One answer per conversation, under the rule its turn began with: its head's (its earliest row
    // still kept, filled or not). A row an older build admitted read the bot's last message alone
    // (its newest prose, once it answered): a marker ending it silences the whole reply, though the
    // answer leaves out a message of only the marker, except to its owner in their own DM.
    const filling = new Set(own.map(groupOf))
    const silencedWhole = new Map<string, boolean>()
    for (const row of rows) {
      const conversation = groupOf(row)
      if (!filling.has(conversation) || silencedWhole.has(conversation)) {
        continue
      }
      const answered = answeredIn(row).prose
      const legacy = row.quietRule === undefined
      const quiet = endsQuiet(turn, answered, legacy)
      if (!quiet) {
        // Every row heard the same answer: its head's rule decides, not a later older row's.
        if (answered) {
          silencedWhole.set(conversation, false)
        }
        continue
      }
      const ownerDm =
        legacy &&
        isSlackDirectMessage(row.conversation) &&
        (ownerAsked.has(keyOf(row.account, row.deliveryId)) ||
          (await askedByOwner?.(turn.sessionId, row.messageId).catch(() => false)) === true)
      silencedWhole.set(conversation, legacy && !ownerDm)
    }
    const fills: JournalConnectorReplyFill[] = []
    for (const row of own) {
      const conversation = groupOf(row)
      const answer = connectorReplyTurnOutcome({
        ...answeredIn(row),
        // Silent only where a follow-up of its own still answers; any other conversation hears it stopped.
        steered: turn.steered === true && isSuperseded(row),
        silencedWhole: silencedWhole.get(conversation) === true
      })
      const baseOutcome = directedOutcome(answer.outcome, directed.get(conversation))
      const outcome =
        answer.outcome === 'no_answer' && baseOutcome === 'no_answer' && isSuperseded(row)
          ? 'unattributed'
          : baseOutcome
      fills.push(
        rowFill(turn, row, {
          outcome,
          prose: answer.prose,
          answerDeliveryId: answers.get(conversation) ?? row.deliveryId,
          acknowledged: staysAcknowledged(turn, row, outcome, leftThread)
        })
      )
    }
    if (await store.fillOutcomes(fills)) {
      filled()
    }
    return { covered, paused: false }
  }
}
