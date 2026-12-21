import {
  agentJournalSubmissionReturnedToCard,
  refusedUsageLimitRefill
} from '../../../shared/agent-session/requests/agent-session-queued-submission'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

export type JournalStatusPosition = { sequence: number; sequenceIndex: number; ordinal: number }
export type JournalStatusItem = { item: AgentJournalRenderItem; position: JournalStatusPosition }
export type JournalStatusItemSelection =
  | { kind: 'boundary'; raw?: true }
  | { kind: 'clear' }
  | { kind: 'next-execution-turn'; after: JournalStatusPosition }
  | {
      kind: 'turns'
      root?: true
      floor?: number
      before?: number
      beforePosition?: JournalStatusPosition
      maxRows?: number
      first?: true
      direction?: 'asc' | 'desc'
    }
  /** Newest first, or oldest first from `after`; fromPerson leaves out another agent's messages. */
  | {
      kind: 'users'
      floor?: number
      unknown?: true
      fromPerson?: true
      after?: JournalStatusPosition
      before?: JournalStatusPosition
      maxRows?: number
    }
  | { kind: 'assistant-prose'; floor?: number; turnItemId?: string }
  | { kind: 'async-question-candidates'; floor?: number }
  | { kind: 'assistant-exists' }
  | { kind: 'prompt' }
  | { kind: 'pending-prompts'; floor?: number }
  | { kind: 'scoped-statuses'; turnItemId: string; floor?: number }
  | {
      kind: 'reply-boundaries'
      turnItemId: string
      before: JournalStatusPosition
      afterOrdinal?: number
      floor?: number
    }
  | ({ kind: 'tools'; after: JournalStatusPosition } & (
      | { running?: true; turnItemId?: never; before?: never }
      | { running?: never; turnItemId: string; before?: JournalStatusPosition }
    ))

export function compareJournalStatusPositions(a: JournalStatusPosition, b: JournalStatusPosition) {
  return a.sequence - b.sequence || a.sequenceIndex - b.sequenceIndex || a.ordinal - b.ordinal
}

export function collectRefillRetries() {
  let retry: { turnItemId: string; resetsAt: number; count: number; at: number } | undefined
  return {
    collect(at: number, tag: NonNullable<ReturnType<typeof refusedUsageLimitRefill>>) {
      retry ??= { turnItemId: tag.turnItemId, resetsAt: tag.resetsAt, count: 0, at }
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

/** A refused send returned to its card or a steer answered inside a turn is not a request boundary. */
export function nonRequestUserSubmission(
  state: JournalSqlStatusContext,
  item: JournalStatusItem['item'],
  refusedRefill?: (
    at: number,
    tag: NonNullable<ReturnType<typeof refusedUsageLimitRefill>>
  ) => boolean
): boolean {
  if (item.body.kind !== 'message' || item.body.role !== 'user') {
    return false
  }
  const send = state.inputForItem(item.itemId)
  const tag = send && refusedRefill && refusedUsageLimitRefill(send)
  if (tag && send && refusedRefill) {
    return refusedRefill(send.resolvedAt ?? send.submittedAt, tag)
  }
  return (
    send !== undefined &&
    (agentJournalSubmissionReturnedToCard(send) || send.answeredInTurn?.via === 'steer')
  )
}
