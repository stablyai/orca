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
import {
  queuedByPersonInOrca,
  type QueuedMessageRow
} from '../queued-messages/queued-message-table'
import {
  createQueuePauseContext,
  failedQueueTurnSequence,
  queuePauseHoldingInContext
} from '../queued-messages/queued-message-pause'
import { claimAgentSessionAttachmentsInTransaction } from '../../agent-session-attachments/agent-session-attachment-claims'

type Target = { sessionId: string; epoch: string }

const MoveCard = lazyZodSchema(() =>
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
    deliveryMode: z.enum(['queue', 'steer']).optional(),
    // Rows keep their ids, so this still names the one turn its sender checked.
    steerIntoTurnItemId: z.string().optional(),
    steerWithRunningTurnOptions: z.literal(true).optional(),
    recovers: z.string().optional(),
    holdReason: z.string().nullable()
  })
)
type MoveCard = z.infer<typeof MoveCard>
/** Every key required, so a field added to a card doesn't compile until it travels or is settled on arrival. */
type Settled<Key extends keyof QueuedMessageRow> = { [K in Key]: QueuedMessageRow[K] }

export const MoveQueue = lazyZodSchema(() =>
  z.strictObject({
    /** The person resumed after the newest failure, whose row travels. */
    resumed: z.boolean(),
    cards: z.array(
      z.strictObject({ card: MoveCard, mark: z.enum(['restart', 'close']).optional() })
    )
  })
)

export function captureMoveQueue(db: Database.Database, target: Target): MovedQueue {
  // Guarded cards bind to this conversation; fail closed by leaving them out of a chat move.
  const rows = readJournalDomainLiveQueueRows(db, target).filter(
    ({ card }) => card.expectedConversationToken === undefined
  )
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
  const { provider } =
    db
      .prepare(
        "SELECT json_extract(record_json,'$.provider') AS provider FROM agent_session_records WHERE session_id=?"
      )
      .get(target.sessionId) ?? {}
  const cards = rows.map(({ card: saved }) => {
    // Send after a failure reads a pick for the chat's own agent as plain options, on the chat's model.
    const pick = saved.state === 'returned' ? saved.targetSelection : undefined
    const card =
      pick?.options && pick.agent === provider
        ? { ...saved, options: pick.options, optionsAgent: pick.agent, targetSelection: undefined }
        : saved
    if (!queuedByPersonInOrca(card)) {
      throw new Error('chat_move_busy')
    }
    const waiting = { ...card, state: 'waiting', holdReason: null }
    const mark = queuePauseHoldingInContext(personal, waiting)
      ? ('close' as const)
      : queuePauseHoldingInContext(all, waiting)
        ? ('restart' as const)
        : undefined
    const moved: Settled<keyof MoveCard> = {
      messageId: card.messageId,
      body: card.body,
      options: card.options,
      optionsAgent: card.optionsAgent,
      targetSelection: card.targetSelection,
      sentAt: card.sentAt,
      // Send after a failure takes the chat's model, as it would here.
      followsChatModel: card.state === 'returned' ? true : card.followsChatModel,
      deliveryMode: card.deliveryMode,
      steerIntoTurnItemId: card.steerIntoTurnItemId,
      steerWithRunningTurnOptions: card.steerWithRunningTurnOptions,
      recovers: card.recovers,
      holdReason: card.state === 'returned' ? QUEUED_MESSAGE_PAUSED_SEND_FAILED : card.holdReason
    }
    return { card: moved, mark }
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
  for (const [i, { card, mark }] of cards.entries()) {
    const settled: Settled<Exclude<keyof QueuedMessageRow, keyof MoveCard>> = {
      // Its place in the list, which travels in order.
      position: i + 1,
      // A returned card arrives as a failed-send hold: its reason and rejection tell of a send to the old agent process.
      state: 'waiting',
      returnedReason: null,
      returnedRejection: null,
      // Links a send of the old chat, which is over.
      consumedAs: null,
      // Guarded cards are omitted at captureMoveQueue so none travel without their guard.
      expectedConversationToken: undefined,
      // Read from the body, never stored.
      fingerprint: '',
      // Only a person's own cards move.
      unattended: false,
      // A place in the old chat's history. The mark says which holds it falls under.
      queuedAt: {
        epoch: target.epoch,
        sequence: mark === 'close' ? resume : mark === 'restart' ? close : restart
      }
    }
    insertJournalDomainQueueRow(db, target, { ...card, ...settled })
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
