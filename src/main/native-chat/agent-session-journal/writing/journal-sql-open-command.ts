import type Database from '../../../sqlite/sync-database'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { JournalWriterCommand } from './journal-writer-command'
import { applyJournalSqlEditLeaseCommand } from '../queued-messages/journal-sql-edit-lease-command'
import { applyJournalDomainInputRecovery } from '../input-order/journal-domain-input-recovery'
import { applyJournalDomainControlCommand } from './journal-domain-control-command'
import {
  journalDomainQueueAwaitsReopen,
  readJournalDomainUserStopInForce
} from '../queued-messages/journal-domain-queue-reads'
import { markJournalDomainDraftsPersonal } from '../queued-messages/journal-domain-queue-pauses'
import {
  readJournalDomainSubmissionAttempt,
  readJournalDomainSubmissionBody,
  type JournalDomainSubmissionTarget
} from '../submissions/journal-domain-submission-records'
import { journalDomainQueueRow } from '../journal-domain-queue-rows'
import {
  isUnsettledQueuedMessage,
  queuedByPersonInOrca
} from '../queued-messages/queued-message-table'
import { finishJournalSqlCommand } from '../journal-sql-command-result'
import { checkpointJournalRequestEvents } from '../request-failures/journal-writer-request-events'
import { journalSqlFailure, type JournalSqlFailure } from '../journal-sql-failure'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { staleSubagentRosterRevisions } from '../item-lifecycle/journal-subagent-liveness'
import { applyJournalDomainLifecycle } from '../item-lifecycle/journal-domain-lifecycle'
import { withdrawOpeningDerivedQueue } from '../queued-messages/journal-open-queue-withdrawal'
import { recoverImportedDshTasks } from '../history-import/journal-dsh-task-recovery'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'

export type JournalOpenRecoveryResult = {
  failures: {
    step: 'pending-unknown' | 'hold-unsent' | 'withdraw-derived' | 'queue-reopen' | 'dsh-tasks'
    failure: JournalSqlFailure
  }[]
  reopenFloor: AgentJournalCursor | null
  /** Sends the earlier process left: kept for the person, or impossible to tell. */
  cutSends: { returned: number; in_doubt: number }
}

/** Opening recovers journal-only obligations at the same writer position, before any reader. */
export function applyJournalSqlOpenCommand(
  db: Database.Database,
  stateDirectory: string,
  command: JournalWriterCommand & {
    operation: Extract<JournalWriterCommand['operation'], { kind: 'open' }>
  },
  savedAt: number
) {
  const opened = applyJournalSqlEditLeaseCommand(db, stateDirectory, command, savedAt)
  const requested = command.operation.recover
  const recover = requested === 'keptWriter' ? undefined : requested
  const { target } = command
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: open returns its physical pre-recovery cursor.
  const openedThrough = opened.value as AgentJournalCursor
  const fence =
    recover?.fence ??
    Number(
      db
        .prepare('SELECT highest_fence FROM journal_chat_state WHERE session_id=? AND epoch=?')
        .get(target.sessionId, target.epoch)!.highest_fence
    )
  // A kept writer's background work still runs; if it ended instead, its exit settles that work.
  if (requested !== 'keptWriter') {
    settleOpeningLiveWork(db, target, savedAt)
  }
  const recovery: JournalOpenRecoveryResult = {
    failures: [],
    reopenFloor: null,
    cutSends: { returned: 0, in_doubt: 0 }
  }
  const attempt = <Value>(
    step: JournalOpenRecoveryResult['failures'][number]['step'],
    run: () => Value
  ) => {
    const restoreEvents = checkpointJournalRequestEvents(db)
    db.exec('SAVEPOINT journal_open_recovery')
    try {
      const value = run()
      db.exec('RELEASE journal_open_recovery')
      return value
    } catch (error) {
      db.exec('ROLLBACK TO journal_open_recovery; RELEASE journal_open_recovery')
      restoreEvents()
      recovery.failures.push({ step, failure: journalSqlFailure(error) })
      return undefined
    }
  }
  if (command.operation.agent === 'dsh' && openedThrough.sequence > 1) {
    attempt('dsh-tasks', () => recoverImportedDshTasks(db, target, savedAt))
  }
  let returnedDraft = false
  for (const kind of recover
    ? (['pending-unknown', 'hold-unsent'] as const)
    : (['hold-unsent'] as const)) {
    const result = attempt(kind, () =>
      applyJournalDomainInputRecovery(
        db,
        target,
        kind === 'pending-unknown'
          ? { kind, fence }
          : { kind, fence, hold: { cause: 'hostRestarted' } },
        { openedThrough },
        savedAt
      )
    )
    returnedDraft ||= kind === 'hold-unsent' && !!result?.cards.some(queuedByPersonInOrca)
    if (kind === 'hold-unsent' && result) {
      const returned = result.cards.filter(
        (card) =>
          isUnsettledQueuedMessage(card) &&
          queuedByPersonInOrca(card) &&
          card.returnedRejection?.kind !== 'cancelled'
      )
      recovery.cutSends.returned = new Set(returned.map((card) => card.messageId)).size
    } else if (result?.promptDispatches?.length) {
      const dispatches = result.promptDispatches
      recovery.cutSends.in_doubt =
        attempt(kind, () => countUnansweredPersonalSends(db, target, dispatches)) ?? 0
    }
    if (result && 'failure' in result.value) {
      recovery.failures.push({ step: kind, failure: result.value.failure })
    }
  }
  attempt('withdraw-derived', () =>
    withdrawOpeningDerivedQueue(db, stateDirectory, target, openedThrough, savedAt)
  )
  // A person's Stop or close while Orca was gone may not have reached it, so their returned message
  // waits for them; other agents' mail, which nobody resumes, runs past it.
  if (recover || returnedDraft) {
    attempt('queue-reopen', () => {
      if (journalDomainQueueAwaitsReopen(db, target)) {
        if (!recover) {
          markJournalDomainDraftsPersonal(db, target)
        }
        const head = db
          .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
          .get(target.sessionId, target.epoch)!
        recovery.reopenFloor = { epoch: target.epoch, sequence: Number(head.last_sequence) + 1 }
        applyJournalDomainControlCommand(
          db,
          target,
          { kind: 'queue-reopen-mark', fence, cause: recover ? 'restart' : 'mail' },
          {},
          savedAt
        )
        recovery.reopenFloor = null
      }
    })
  }
  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(target.sessionId, target.epoch)!
  const sequence = Number(head.last_sequence)
  return {
    ...finishJournalSqlCommand(
      db,
      stateDirectory,
      command,
      {
        cursor: { epoch: target.epoch, sequence },
        inputChanged: opened.inputChanged || sequence !== openedThrough.sequence,
        items: [],
        cards: [],
        receipts: [],
        editDeadline: opened.publication?.editDeadline
      },
      openedThrough,
      []
    ),
    openRecovery: recovery
  }
}

function settleOpeningLiveWork(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  savedAt: number
): void {
  let after: [number, string] | undefined
  for (;;) {
    const rows = db
      .prepare(`SELECT ordinal,item_id,payload_json FROM journal_items
      INDEXED BY journal_items_unsettled WHERE session_id=? AND epoch=? AND hidden=0
      AND (lifecycle_state IN ('running','pending') OR live_work=1) AND live_work=1
      ${after ? 'AND (ordinal,item_id)>(?,?)' : ''} ORDER BY ordinal,item_id LIMIT 128`)
      .all(target.sessionId, target.epoch, ...(after ?? []))
    const items: AgentJournalRenderItem[] = rows.map((row) =>
      readJournalStoredItem(db, [target.sessionId, target.epoch], row.payload_json)
    )
    const revisions = staleSubagentRosterRevisions(items)
    if (revisions.length > 0) {
      const head = db
        .prepare(`SELECT last_sequence,highest_fence FROM journal_chat_state
        WHERE session_id=? AND epoch=?`)
        .get(target.sessionId, target.epoch)!
      applyJournalDomainLifecycle(
        db,
        target,
        {
          settlementId: `open-live-work:${Number(head.last_sequence)}`,
          fence: Number(head.highest_fence),
          recovered: true,
          mutations: revisions.map((revision) => ({
            ...revision,
            kind: 'item',
            turnScope: AGENT_JOURNAL_THREAD_SCOPE
          }))
        },
        savedAt
      )
    }
    if (rows.length < 128) {
      return
    }
    const last = rows.at(-1)!
    after = [Number(last.ordinal), String(last.item_id)]
  }
}

/** Count each original message once, including the source cards of a combined send. */
function countUnansweredPersonalSends(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  dispatches: readonly { clientMessageId: string }[]
): number {
  const stop = readJournalDomainUserStopInForce(db, target)
  const personal = new Set<string>()
  for (const { clientMessageId } of dispatches) {
    const attempt = readJournalDomainSubmissionAttempt(db, target, clientMessageId)
    if (!attempt || (stop && stop.sequence > attempt.sequence)) {
      continue
    }
    const { batchMessageIds, familyId } = attempt.admission
    if (batchMessageIds || familyId) {
      for (const id of batchMessageIds ?? [familyId!]) {
        const row = journalDomainQueueRow(db, target, id)
        if (row && queuedByPersonInOrca(row.card)) {
          personal.add(id)
        }
      }
    } else if (attempt.admittedPersonal) {
      const body =
        attempt.admission.body ?? readJournalDomainSubmissionBody(db, target, clientMessageId)
      if (body && queuedByPersonInOrca({ body })) {
        personal.add(clientMessageId)
      }
    }
  }
  return personal.size
}
