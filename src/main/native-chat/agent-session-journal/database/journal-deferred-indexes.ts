import type Database from '../../../sqlite/sync-database'
import { JOURNAL_PRODUCER_ORDINAL_INDEX } from './journal-producer-ordinal-index'
import {
  AGENT_SESSION_ATTACHMENT_CLAIMS_SESSION_INDEX,
  JOURNAL_ITEMS_PREDICTION_DENIED_STATUS_INDEX,
  JOURNAL_ITEMS_ROOT_CHAT_MESSAGE_INDEX,
  JOURNAL_QUEUE_CONSUMED_AS_INDEX,
  JOURNAL_SUBMISSION_ACCEPTED_FENCE_INDEX,
  JOURNAL_SUBMISSION_QUEUED_CARD_SETTLED_INDEX,
  JOURNAL_SUBMISSION_UNSETTLED_HANDED_OVER_INDEX,
  JOURNAL_SUBMISSION_PERSON_TIME_INDEX,
  JOURNAL_SUBMISSION_PERSON_CARD_INDEX,
  JOURNAL_QUEUE_SENT_TIME_INDEX,
  JOURNAL_QUEUE_PERSON_PENDING_INDEX,
  QUEUE_CARD_SENDER_KIND_SQL
} from './journal-submission-window-indexes'

// Built after the host is serving, when the writer is idle and WAL-admitted: sync table scans over
// populated upgrades can exceed the chat-host startup deadline on slower disks (#53792, #57489).
const JOURNAL_DEFERRED_INDEX_SPECS = [
  { name: 'journal_submission_person_time', sql: JOURNAL_SUBMISSION_PERSON_TIME_INDEX },
  { name: 'journal_submission_person_card', sql: JOURNAL_SUBMISSION_PERSON_CARD_INDEX },
  { name: 'journal_queue_sent_time', sql: JOURNAL_QUEUE_SENT_TIME_INDEX },
  { name: 'journal_queue_person_pending', sql: JOURNAL_QUEUE_PERSON_PENDING_INDEX },
  {
    name: 'journal_queue_agent_cards',
    sql: `CREATE INDEX IF NOT EXISTS journal_queue_agent_cards
  ON journal_queue_cards(session_id, epoch, position, message_id)
  WHERE state IN ('waiting','returned') AND ${QUEUE_CARD_SENDER_KIND_SQL}='agent';`
  },
  { name: 'journal_items_producer_ordinal', sql: JOURNAL_PRODUCER_ORDINAL_INDEX },
  {
    name: 'journal_submission_queued_card_settled',
    sql: JOURNAL_SUBMISSION_QUEUED_CARD_SETTLED_INDEX
  },
  { name: 'journal_queue_consumed_as', sql: JOURNAL_QUEUE_CONSUMED_AS_INDEX },
  { name: 'journal_submission_accepted_fence', sql: JOURNAL_SUBMISSION_ACCEPTED_FENCE_INDEX },
  {
    name: 'journal_submission_unsettled_handed_over',
    sql: JOURNAL_SUBMISSION_UNSETTLED_HANDED_OVER_INDEX
  },
  {
    name: 'journal_items_prediction_denied_status',
    sql: JOURNAL_ITEMS_PREDICTION_DENIED_STATUS_INDEX
  },
  {
    name: 'agent_session_attachment_claims_session',
    sql: AGENT_SESSION_ATTACHMENT_CLAIMS_SESSION_INDEX
  },
  {
    name: 'journal_items_root_chat_message',
    sql: JOURNAL_ITEMS_ROOT_CHAT_MESSAGE_INDEX
  }
] as const

const FIRST_TRY_MS = 30_000
const BETWEEN_INDEXES_MS = 1_000
const MAX_WAIT_MS = 5 * 60_000

function hasIndex(db: Database.Database, name: string): boolean {
  return (
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get(name) !== undefined
  )
}

/** Builds the indexes left out of open; false when a build failed. */
export function buildJournalDeferredIndexes(db: Database.Database): boolean {
  try {
    for (const spec of JOURNAL_DEFERRED_INDEX_SPECS) {
      db.exec(spec.sql)
    }
    return true
  } catch {
    return false
  }
}

/** One missing index per idle turn after serving; returns a cancel handle and notifies `onAfterBuild` after each DDL attempt. */
function startJournalDeferredIndexes(
  db: Database.Database,
  busy: () => boolean,
  delayMs = FIRST_TRY_MS,
  onAfterBuild?: () => void
): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = (waitMs: number, index: number): void => {
    if (stopped || index >= JOURNAL_DEFERRED_INDEX_SPECS.length) {
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      if (stopped) {
        return
      }
      if (busy() || db.isTransaction) {
        schedule(Math.min(waitMs * 2, MAX_WAIT_MS), index)
        return
      }
      let next = index
      try {
        while (
          next < JOURNAL_DEFERRED_INDEX_SPECS.length &&
          hasIndex(db, JOURNAL_DEFERRED_INDEX_SPECS[next]!.name)
        ) {
          next += 1
        }
      } catch {
        return
      }
      if (next >= JOURNAL_DEFERRED_INDEX_SPECS.length) {
        return
      }
      let failed = false
      try {
        db.exec(JOURNAL_DEFERRED_INDEX_SPECS[next]!.sql)
      } catch {
        failed = true
      } finally {
        onAfterBuild?.()
      }
      if (!failed) {
        schedule(BETWEEN_INDEXES_MS, next + 1)
      }
    }, waitMs)
    timer.unref?.()
  }
  schedule(delayMs, 0)
  return () => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
  }
}

/** Idempotent start/stop owner for a worker's deferred index schedule. */
export function createJournalDeferredIndexController() {
  let started = false
  let stopFn: (() => void) | undefined
  return {
    start(
      db: Database.Database | undefined,
      readOnly: boolean,
      busy: () => boolean,
      onAfterBuild?: () => void
    ) {
      if (started || readOnly || !db) {
        return
      }
      started = true
      stopFn = startJournalDeferredIndexes(db, busy, undefined, onAfterBuild)
    },
    stop() {
      stopFn?.()
      stopFn = undefined
    }
  }
}
