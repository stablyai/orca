import {
  JOURNAL_CONNECTOR_REPLY_PROSE_BYTES,
  type JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import {
  connectorReplyConversationKey,
  connectorReplyTurnOutcome,
  isLaterSubmission,
  isQueuedSubmissionWaiting,
  latestSubmissionForMessageId,
  supersededEmptyConversations
} from '../../shared/agent-session/journal/journal-connector-reply-turn'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import type { ReplyRecoveryVerdict } from './external-conversation-reply-evidence'

export type HeldAnswerView = {
  cutTurnVerdict: (cutTurnId: string) => string | null
  cutTurnWords: (cutTurnId: string) => string
  isSupersededEmpty: (
    cutTurnId: string,
    row: Pick<JournalConnectorReplyRow, 'account' | 'conversation'>
  ) => boolean
  submissionOf: (row: JournalConnectorReplyRow) => AgentJournalSubmission | undefined
}

/** Cached per-cut checker for whether an empty cut turn was superseded for a row's conversation. */
export function supersededEmptyChecker(
  snapshot: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  turnRowOf: (cutTurnId: string) => AgentJournalRenderItem | undefined,
  openerIdOf: (id: string | undefined) => string | undefined,
  openerIds: ReadonlyMap<string, string>
): HeldAnswerView['isSupersededEmpty'] {
  const cache = new Map<string, Set<string>>()
  return (cutTurnId, row) => {
    let set = cache.get(cutTurnId)
    if (!set) {
      const turnRow = turnRowOf(cutTurnId)
      const turn = turnRow && readAgentJournalTurn(turnRow.body)
      set = supersededEmptyConversations(
        snapshot,
        turnRow?.itemId ?? cutTurnId,
        openerIdOf(turn?.userItemId),
        openerIds
      )
      cache.set(cutTurnId, set)
    }
    return set.has(connectorReplyConversationKey(row.account, row.conversation))
  }
}

export type QueuedSupersededView = {
  snapshot: Pick<AgentJournalSnapshot, 'submissions'>
  submissionOf: (row: JournalConnectorReplyRow) => AgentJournalSubmission | undefined
  turnOpenedBy: (messageId: string) => unknown
}

/** Conversations with a live open queued follow-up row whose request has not yet begun to run. */
export function queuedSupersededConversations(
  rows: readonly JournalConnectorReplyRow[],
  view: QueuedSupersededView
): Set<string> {
  const conversations = new Set<string>()
  for (const row of rows) {
    if (!row.fill && !row.cut && row.claimMessageId === undefined && row.queued) {
      const byId = latestSubmissionForMessageId(view.snapshot.submissions, row.messageId)
      const byDelivery = view.submissionOf(row)
      const submission =
        byId && byDelivery
          ? isLaterSubmission(byId, byDelivery)
            ? byId
            : byDelivery
          : (byId ?? byDelivery)
      if (
        submission === undefined ||
        (isQueuedSubmissionWaiting(submission) &&
          view.turnOpenedBy(submission.clientMessageId) === undefined)
      ) {
        conversations.add(connectorReplyConversationKey(row.account, row.conversation))
      }
    }
  }
  return conversations
}

/** A row held for an empty turn's retry that never ran (refused, or the app quit first), whose
 *  turn finished: answered by any words before its last tool, or silently unattributed if a
 *  follow-up from the same conversation superseded the empty turn. */
export function heldAnswer(
  row: JournalConnectorReplyRow,
  view: HeldAnswerView,
  queuedConversations?: ReadonlySet<string>
): ReplyRecoveryVerdict | null {
  if (!row.emptyRetried || !row.cut || view.cutTurnVerdict(row.cut.turnId) !== 'success') {
    return null
  }
  const { outcome, prose } = connectorReplyTurnOutcome({
    outcome: 'success',
    prose: view.cutTurnWords(row.cut.turnId),
    bot: true
  })
  if (row.directedSlack && row.acknowledged && (outcome === 'quiet' || outcome === 'no_answer')) {
    return { outcome: 'quiet' }
  }
  if (
    outcome === 'no_answer' &&
    (view.isSupersededEmpty(row.cut.turnId, row) ||
      queuedConversations?.has(connectorReplyConversationKey(row.account, row.conversation)) ===
        true)
  ) {
    return { outcome: 'unattributed' }
  }
  if (row.directedSlack && (outcome === 'quiet' || outcome === 'no_answer')) {
    return { outcome: 'no_answer', ...(row.retryToolsRan ? { toolsRan: true as const } : {}) }
  }
  return prose
    ? { outcome, prose: capAnswer(prose, JOURNAL_CONNECTOR_REPLY_PROSE_BYTES) }
    : { outcome }
}
