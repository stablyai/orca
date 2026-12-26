import { refusedUsageLimitContinue } from '../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { isStructuredAgentSessionNonRequestRow } from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import {
  refusedUsageLimitRefill,
  agentJournalSubmissionReturnedToCard
} from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { isJournalSqlNoWorkWakeTurn } from '../status/journal-sql-wake-turn'
import type { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import type { JournalStatusItem } from '../status/journal-status-items'

/** Rows every request-boundary scan looks past: non-request rows, refused sends their queued
 *  card took back, steers answered inside a turn, and wake turns the agent did no work in. */
export function isJournalSqlSkippedRequestRow(
  state: JournalSqlStatusContext,
  item: JournalStatusItem['item'],
  commands: Pick<ReadonlySet<string>, 'has'>
): boolean {
  if (isStructuredAgentSessionNonRequestRow(item, commands)) {
    return true
  }
  if (item.body.kind !== 'message' || item.body.role !== 'user') {
    return isJournalSqlNoWorkWakeTurn(state.scope, item)
  }
  const send = state.inputForItem(item.itemId)
  return (
    send !== undefined &&
    (agentJournalSubmissionReturnedToCard(send) ||
      send.answeredInTurn?.via === 'steer' ||
      refusedUsageLimitContinue(send))
  )
}

export function collectRefillRetries() {
  let retry:
    | { messageId: string; turnItemId: string; resetsAt?: number; count: number; at: number }
    | undefined
  return {
    collect(
      at: number,
      tag: NonNullable<ReturnType<typeof refusedUsageLimitRefill>>,
      messageId: string
    ) {
      retry ??= { messageId, turnItemId: tag.turnItemId, resetsAt: tag.resetsAt, count: 0, at }
      if (tag.turnItemId !== retry.turnItemId || tag.resetsAt !== retry.resetsAt) {
        return false
      }
      retry.count++
      retry.at = Math.max(retry.at, at)
      return true
    },
    get retry() {
      return retry
    }
  }
}

export function skipRefill(
  state: JournalSqlStatusContext,
  item: JournalStatusItem['item'],
  refusedRefill: (
    at: number,
    tag: NonNullable<ReturnType<typeof refusedUsageLimitRefill>>,
    messageId: string
  ) => boolean
): boolean {
  if (item.body.kind !== 'message' || item.body.role !== 'user') {
    return false
  }
  const send = state.inputForItem(item.itemId)
  const tag = send && refusedUsageLimitRefill(send)
  if (tag && send) {
    return refusedRefill(send.resolvedAt ?? send.submittedAt, tag, send.clientMessageId)
  }
  return false
}
