import type { JournalReopenFloor } from './queued-messages/queued-message-pause-marks'
import type { JournalCurrentWorkAuthority } from './journal-observer-read'
import {
  selectJournalEligibleQueueCard,
  journalDomainResolvedInputEligibility
} from './journal-domain-input-eligibility'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlWork, readJournalSqlWorkInput } from './journal-sql-work-read'
import { sameJournalCursor } from './replay/journal-cursor'
import { copyJournalCurrentWorkAuthority } from './journal-observer-read'
import type { JournalSqlWorkResult, JournalWorkRead } from './journal-work-read'
import type { JournalMailCustody } from './journal-writer-host-facts'
import { readJournalDomainQueuePauseContext } from './journal-domain-queue-pauses'
import type { JournalLatestStop } from './context-epochs/journal-stop-turn-end'
import { failureHoldsMail, type DerivedQueuePause } from './queued-messages/queued-message-pause'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'
import { journalDomainQueueRow } from './journal-domain-queue-rows'
import {
  journalDomainQueueAwaitsReopen,
  readJournalDomainQueueHead,
  readJournalDomainQueueList,
  readJournalDomainQueuePauses,
  readJournalDomainReturnedCards,
  type JournalQueueReadCard,
  type JournalReturnedCard,
  readJournalDomainUserStopInForce
} from './journal-domain-queue-reads'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'
import type { JournalSqlScope } from './journal-sql-scope'
import {
  readAttachmentCheck,
  type AttachmentLookup
} from './queued-messages/journal-attachment-check'
import {
  AgentSessionRefusalError,
  type AgentSessionWireRefusal
} from '../../../shared/agent-session/failures/agent-session-wire-refusals'

/** Host-memory facts a queue read needs, sent as data like the writer's facts. */
export type JournalSqlQueueFacts = {
  reopenFloor: JournalReopenFloor | null
  mail?: JournalMailCustody
}

export type JournalSqlQueueRead = { facts: JournalSqlQueueFacts } & (
  | {
      kind: 'eligible-input-card'
      authority: JournalCurrentWorkAuthority
      allowSteer: boolean
      now: number
      resolved?: JournalSqlWorkResult
    }
  | { kind: 'list' }
  | { kind: 'get'; messageId: string }
  | { kind: 'attachment-check'; query: AttachmentLookup }
  | { kind: 'revision' }
  | { kind: 'cleared-through' }
  | { kind: 'next-input-card'; automatic: boolean; steer: boolean; now: number }
  | { kind: 'failure-holds' }
  | { kind: 'edit-held'; messageId: string; now: number }
  | { kind: 'returned'; now: number }
  | { kind: 'pauses' }
  | { kind: 'user-stop-in-force' }
  | { kind: 'reopen-mark' }
)

export type JournalSqlQueueReadResult =
  | { kind: 'eligible-input-card'; card: QueuedMessageRow | null; work?: JournalSqlWorkResult }
  | { kind: 'list'; cards: JournalQueueReadCard[] }
  | {
      kind: 'get'
      card: QueuedMessageRow | null
      hasWriterTarget: boolean
      nonBotAtAdmission: boolean
    }
  | {
      kind: 'attachment-check'
      check: ReturnType<typeof readAttachmentCheck>
      refusal?: AgentSessionWireRefusal
    }
  | { kind: 'revision'; revision: string }
  | { kind: 'cleared-through'; sequence: number }
  | { kind: 'next-input-card'; card: QueuedMessageRow | null }
  | { kind: 'failure-holds'; held: boolean }
  | { kind: 'edit-held'; held: boolean }
  | { kind: 'returned'; cards: JournalReturnedCard[] }
  | { kind: 'pauses'; pauses: DerivedQueuePause[] }
  | { kind: 'user-stop-in-force'; stop: JournalLatestStop | null }
  /** Whether this handle owes a reopen mark, and where one written now would begin. */
  | { kind: 'reopen-mark'; awaits: boolean; since: number }

/** Named queue reads on the current cards, typed head facts and persisted edit holds of one snapshot. */
export function readJournalSqlQueue(
  read: JournalSqlScope,
  operation: JournalSqlQueueRead
): JournalSqlQueueReadResult {
  const { db } = read
  const target = { sessionId: read.sessionId, epoch: read.epoch }
  const { facts } = operation
  switch (operation.kind) {
    case 'attachment-check': {
      try {
        return {
          kind: operation.kind,
          check: readAttachmentCheck(db, target, operation.query, facts.reopenFloor)
        }
      } catch (error) {
        if (error instanceof AgentSessionRefusalError) {
          return { kind: operation.kind, check: null, refusal: error.refusal }
        }
        throw error
      }
    }
    case 'eligible-input-card': {
      if (operation.resolved) {
        const context = new JournalSqlStatusContext(read, 'input')
        const prior = operation.resolved
        const cursor = { epoch: context.epoch, sequence: context.sequence }
        const physicalCursor = { epoch: read.epoch, sequence: context.sequence }
        const input: Extract<JournalWorkRead, { kind: 'input' }> = {
          kind: 'input',
          now: operation.now,
          facts,
          allowSteer: operation.allowSteer
        }
        const state = prior.result.kind === 'state' ? prior.result.state : undefined
        const reusable =
          state &&
          sameJournalCursor(prior.cursor, cursor) &&
          sameJournalCursor(prior.physicalCursor, physicalCursor) &&
          JSON.stringify(copyJournalCurrentWorkAuthority(prior.authority)) ===
            JSON.stringify(operation.authority)
        const work =
          reusable && state
            ? {
                cursor,
                physicalCursor,
                authority: operation.authority,
                result: readJournalSqlWorkInput(context, operation.authority, input, state, () =>
                  journalDomainResolvedInputEligibility(context, state)
                )
              }
            : readJournalSqlWork(context, { authority: operation.authority, operation: input })
        if (work.result.kind !== 'input') {
          throw new Error('journal queue work answer changed kind')
        }
        return {
          kind: operation.kind,
          card: 'card' in work.result.queue ? work.result.queue.card : null,
          work
        }
      }
      const selected = selectJournalEligibleQueueCard(
        read,
        operation.authority,
        operation.now,
        facts,
        operation.allowSteer
      )
      return { kind: operation.kind, card: selected.kind === 'selected' ? selected.card : null }
    }
    case 'list':
      return { kind: 'list', cards: readJournalDomainQueueList(db, target) }
    case 'get': {
      const row = journalDomainQueueRow(db, target, operation.messageId)
      return {
        kind: 'get',
        card: row?.card ?? null,
        hasWriterTarget: !!row?.writerTarget,
        nonBotAtAdmission: row?.nonBotAtAdmission === true
      }
    }
    case 'revision': {
      const { queueRevision } = readJournalDomainQueueHead(db, target)
      return { kind: 'revision', revision: `${target.epoch}:${queueRevision}` }
    }
    case 'cleared-through':
      return {
        kind: 'cleared-through',
        sequence: readJournalDomainQueueHead(db, target).clearedThrough
      }
    case 'next-input-card': {
      const selected = nextJournalDomainQueueCard(db, target, {
        reopenFloor: facts.reopenFloor,
        now: operation.now,
        steer: operation.steer,
        automatic: operation.automatic,
        mail: facts.mail
      })
      return { kind: 'next-input-card', card: selected.kind === 'selected' ? selected.card : null }
    }
    case 'failure-holds':
      return {
        kind: 'failure-holds',
        held: readJournalDomainQueuePauseContext(db, target, facts.reopenFloor, []).pauses.some(
          failureHoldsMail
        )
      }
    case 'edit-held':
      return {
        kind: 'edit-held',
        held:
          db
            .prepare(`SELECT 1 FROM journal_edit_leases AS lease JOIN journal_queue_cards AS card
              ON card.session_id=lease.session_id AND card.epoch=lease.epoch
                AND card.message_id=lease.message_id AND card.revision=lease.card_revision
              WHERE lease.session_id=? AND lease.epoch=? AND lease.message_id=?
                AND lease.expires_at>?`)
            .get(target.sessionId, target.epoch, operation.messageId, operation.now) !== undefined
      }
    case 'returned':
      return { kind: 'returned', cards: readJournalDomainReturnedCards(db, target, operation.now) }
    case 'pauses':
      return {
        kind: 'pauses',
        pauses: readJournalDomainQueuePauses(db, target, facts.reopenFloor)
      }
    case 'user-stop-in-force':
      return { kind: 'user-stop-in-force', stop: readJournalDomainUserStopInForce(db, target) }
    case 'reopen-mark':
      return {
        kind: 'reopen-mark',
        awaits: journalDomainQueueAwaitsReopen(db, target),
        since: readJournalDomainQueueHead(db, target).lastSequence + 1
      }
  }
}
