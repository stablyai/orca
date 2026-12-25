// What Orca's own records say about the turn a bot is running, beside whom it acts for, so its
// items and requests can keep an earlier request's key (bot-continued-request.ts reads which):
//   - the room operation that delivered the message opening it (a group member's turn);
//   - the item mail that woke it, when only Orca's item mail and workers' reports did since the turn
//     it was read from (the owner's answer or comment on an item);
//   - the turn it resumes, when Orca's own continue after a restart or a usage limit opened it.
// Never read from a message's words.
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { RESTART_CONTINUATION_ROW_PREFIX } from '../../shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { findInNativeChatTurn } from '../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { nativeChatUsageLimitOfRow } from '../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import {
  usageLimitContinueTag,
  usageLimitContinueTagOf
} from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import {
  readBotActingTurnWithin,
  turnWindows,
  type BotActingTurn,
  type BotActingTurnLookups
} from './access/bot-request-asker'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isOrcaOwnSend } from '../../shared/bots/bot-group-turn-operations'
import { submissionOf } from './bot-typed-in-orca'
import { isRootTurnRecord, isRootUserMessage } from './bot-turn-messages'

/** An acting turn with what Orca's records say it may continue. */
export type BotContinuedTurn = BotActingTurn & {
  /** Orca's own send opened it: a continue among them may resume a turn past a one-turn read. */
  openedByOrca: boolean
  /** The room operation that delivered the message opening it. */
  openerOperationId?: string
  /** Orca's item mail that woke the turns read back past to reach this one. */
  itemMailIds?: string[]
  /** The turn Orca's own continue resumes; null when none is readable, absent for any other opener. */
  resumes?: BotContinuedTurn | null
}

function itemMailIdsOf(body: AgentJournalItemBody): string[] {
  const mail = body.kind === 'message' ? body.from?.orchestration : undefined
  return mail?.message === 'mail-notice'
    ? mail.messages.flatMap((message) =>
        message.from === BOT_ITEM_MAIL_SENDER ? [message.messageId] : []
      )
    : []
}

/** The newest item mail among the turns read back past to reach `turn`; none when `turn` is the
 *  newest, which a person or a request opened whatever mail it took. */
function itemMailIdsBefore(
  turn: BotActingTurn,
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): string[] {
  for (const window of turnWindows(items, submissions, null)) {
    if (window.some((item) => item.itemId === turn.rootItemId)) {
      return []
    }
    const ids = window.flatMap((item) => itemMailIdsOf(item.body))
    if (ids.length > 0) {
      return ids
    }
  }
  return []
}

/** Orca's continue after a restart: a host send its restart continuation noted as continued. */
function restartContinued(
  opener: AgentJournalRenderItem,
  items: readonly AgentJournalRenderItem[]
) {
  for (const item of items) {
    if (item.sequence <= opener.sequence) {
      continue
    }
    if (isRootUserMessage(item)) {
      return false
    }
    const key = parseAgentJournalItemKey(item.itemId)
    if (
      item.body.kind === 'status' &&
      item.body.tone === undefined &&
      key?.provider === 'orca' &&
      key.clientMessageId.startsWith(RESTART_CONTINUATION_ROW_PREFIX)
    ) {
      return true
    }
  }
  return false
}

/** Orca's continue of a usage-limit cut, by the cut turn its send names; null when `items` reach no
 *  turn that could tell. */
function usageLimitContinued(
  opener: AgentJournalRenderItem,
  sent: AgentJournalSubmission,
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): boolean | null {
  const tag = usageLimitContinueTagOf(sent.clientMessageId)
  if (tag === undefined) {
    return false
  }
  const before = items.filter((item) => item.sequence < opener.sequence && isRootTurnRecord(item))
  // An account switch's time stands in for a reset the limit never named, so only the send says it.
  const switched = sent.usageLimitContinuation
  if (switched) {
    return (
      usageLimitContinueTag(switched) === tag &&
      (before.some((item) => item.itemId === switched.turnItemId) || null)
    )
  }
  const previous = before.at(-1)
  if (!previous) {
    return null
  }
  const resetsAt = findInNativeChatTurn(items, previous.itemId, nativeChatUsageLimitOfRow)?.resetsAt
  if (
    resetsAt !== undefined &&
    usageLimitContinueTag({ turnItemId: previous.itemId, resetsAt }) === tag
  ) {
    return true
  }
  // A continue that failed (the account was signed out) is sent again for the same cut.
  const userItemId = readAgentJournalTurn(previous.body)?.userItemId
  const earlierSend = userItemId ? submissionOf({ itemId: userItemId }, submissions) : undefined
  return (
    earlierSend !== undefined &&
    isOrcaOwnSend(earlierSend) &&
    usageLimitContinueTagOf(earlierSend.clientMessageId) === tag
  )
}

/** Of a read holding its newest `newestTurns` turns whole, how many of those began before `opener`. */
function heldTurnsBefore(
  items: readonly AgentJournalRenderItem[],
  opener: AgentJournalRenderItem,
  newestTurns: number
): number {
  const records = items.filter(isRootTurnRecord)
  const floor = records.at(-newestTurns)?.sequence ?? 0
  return records.filter((item) => item.sequence >= floor && item.sequence < opener.sequence).length
}

/** `turn` as read from `items`, with what Orca's records add about it (see the top of the file).
 *  Null when a continue reaches past the `newestTurns` a bounded read holds, so the reader widens. */
export function withContinuation(
  turn: BotActingTurn,
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  lookups: BotActingTurnLookups,
  newestTurns: number | null
): BotContinuedTurn | null {
  const opener = items.find((item) => item.itemId === (turn.openedItemId ?? turn.rootItemId))
  const sent = opener ? submissionOf(opener, submissions) : undefined
  const itemMailIds = itemMailIdsBefore(turn, items, submissions)
  const openedByOrca = sent !== undefined && isOrcaOwnSend(sent)
  const facts = {
    ...turn,
    openedByOrca,
    ...(sent ? { openerOperationId: sent.queuedMessageId ?? sent.clientMessageId } : {}),
    ...(itemMailIds.length > 0 ? { itemMailIds } : {})
  }
  if (!opener || !openedByOrca) {
    return facts
  }
  const earlier = items.filter((item) => item.sequence < opener.sequence)
  const continued =
    restartContinued(opener, items) || usageLimitContinued(opener, sent, items, submissions)
  const earlierTurns = newestTurns === null ? null : heldTurnsBefore(items, opener, newestTurns)
  if ((continued === null && newestTurns !== null) || (continued && earlierTurns === 0)) {
    return null
  }
  if (!continued) {
    return facts
  }
  // The turn it resumes is read from the rows before it, as if the chat ended there.
  const prior = readBotActingTurnWithin(earlier, lookups, submissions, earlierTurns)
  if (!prior) {
    return null
  }
  if (!prior.rootItemId) {
    return { ...facts, resumes: null }
  }
  const resumes = withContinuation(prior, earlier, submissions, lookups, earlierTurns)
  const newest = earlier.findLast(isRootTurnRecord)
  return (
    resumes && {
      ...facts,
      resumes: newest ? { ...resumes, turnItemId: newest.itemId } : resumes
    }
  )
}
