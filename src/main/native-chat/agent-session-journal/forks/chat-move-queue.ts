import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { AgentSessionExecutionOptionsSchema } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type Database from '../../../sqlite/sync-database'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isAdmissibleAgentJournalMessageBody } from '#shared/agent-session/journal/agent-session-journal-schemas'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { isStructuredAgentSessionTargetSelection } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { insertJournalDomainQueueRow } from '../journal-domain-queue-rows'
import { readJournalDomainQueuePauseContext } from '../queued-messages/journal-domain-queue-pauses'
import { readJournalDomainLiveQueueRows } from '../queued-messages/journal-domain-queue-reads'
import { writeJournalDomainQueueReopenMark } from '../queued-messages/journal-domain-queue-reopen-mark'
import { queuedByPersonInOrca } from '../queued-messages/queued-message-table'
import {
  createQueuePauseContext,
  failedQueueTurnSequence,
  queuePauseHoldingInContext
} from '../queued-messages/queued-message-pause'
import { claimAgentSessionAttachmentsInTransaction } from '../../agent-session-attachments/agent-session-attachment-claims'

type Target = { sessionId: string; epoch: string }

export const MoveQueue = lazyZodSchema(() =>
  z.strictObject({
    /** The person resumed after the newest failure, whose row travels. */
    resumed: z.boolean(),
    cards: z.array(
      z.strictObject({
        messageId: z.string().min(1),
        body: z.custom<AgentJournalMessageItem>(isAdmissibleAgentJournalMessageBody),
        options: AgentSessionExecutionOptionsSchema.optional(),
        optionsAgent: z.string().optional(),
        targetSelection: z
          .custom<StructuredAgentSessionTargetSelection>(isStructuredAgentSessionTargetSelection)
          .optional(),
        sentAt: z.number().optional(),
        followsChatModel: z.literal(true).optional(),
        holdReason: z.string().nullable(),
        mark: z.enum(['restart', 'close']).optional()
      })
    )
  })
)

export function captureMoveQueue(db: Database.Database, target: Target): MovedQueue {
  const rows = readJournalDomainLiveQueueRows(db, target)
  const messageIds = rows.map(({ card }) => card.messageId)
  const { clearMembers, ...facts } = readJournalDomainQueuePauseContext(
    db,
    target,
    null,
    messageIds
  )
  const failedAt = facts.failedAt ?? 0
  const resumed = failedAt > 0 && !failedQueueTurnSequence(failedAt, facts.marks.resumedSequence)
  // The failed turn's row travels, so its hold comes back by itself.
  const everyHold = { ...facts, failedAt: 0 }
  const all = createQueuePauseContext(everyHold, clearMembers)
  const marks = { ...facts.marks, restartReleasedSequence: Infinity }
  const personal = createQueuePauseContext({ ...everyHold, marks }, clearMembers)
  const cards = rows.map(({ card }) => {
    if (!queuedByPersonInOrca(card)) {
      throw new Error('chat_move_busy')
    }
    const { messageId, body, options, optionsAgent, targetSelection, sentAt, followsChatModel } =
      card
    const waiting = { ...card, state: 'waiting', holdReason: null }
    const mark = queuePauseHoldingInContext(personal, waiting)
      ? ('close' as const)
      : queuePauseHoldingInContext(all, waiting)
        ? ('restart' as const)
        : undefined
    return {
      messageId,
      body,
      options,
      optionsAgent,
      targetSelection,
      sentAt,
      followsChatModel,
      holdReason: card.state === 'returned' ? QUEUED_MESSAGE_PAUSED_SEND_FAILED : card.holdReason,
      mark
    }
  })
  return { resumed, cards }
}

export type MovedQueue = z.infer<typeof MoveQueue>

export function installMoveQueue(
  db: Database.Database,
  stateDirectory: string,
  target: Target,
  sequence: number,
  { resumed, cards }: MovedQueue
) {
  if (!resumed && !cards.length) {
    return
  }
  // A Resume counts only after the failure, which can be the newest row, and before any mark.
  const resume = sequence + 1
  // Two adjacent boundaries keep a personal hold in force when a restart is released.
  const close = resume + 1
  const restart = close + 1
  db.prepare(
    `UPDATE journal_chat_state SET last_sequence=?,queue_revision=?,queue_resumed_sequence=?
      WHERE session_id=? AND epoch=?`
  ).run(restart, restart, resumed ? resume : 0, target.sessionId, target.epoch)
  for (const [i, { mark, ...card }] of cards.entries()) {
    insertJournalDomainQueueRow(db, target, {
      ...card,
      position: i + 1,
      state: 'waiting',
      fingerprint: '',
      unattended: false,
      consumedAs: null,
      returnedReason: null,
      returnedRejection: null,
      queuedAt: {
        epoch: target.epoch,
        sequence: mark === 'close' ? resume : mark === 'restart' ? close : restart
      }
    })
    claimAgentSessionAttachmentsInTransaction(db, {
      stateDirectory,
      sessionId: target.sessionId,
      body: card.body,
      required: false,
      now: Date.now()
    })
  }
  if (cards.some((c) => c.mark === 'close')) {
    writeJournalDomainQueueReopenMark(db, target, restart, close, 'close')
  }
  if (cards.some((c) => c.mark === 'restart')) {
    writeJournalDomainQueueReopenMark(db, target, restart, restart, 'restart')
  }
}
