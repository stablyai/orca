import { describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { journalDomainSubmissionColumns } from './journal-domain-submission-columns'
import {
  readJournalDomainSendContextRetained,
  SEND_CONTEXT_RETAINED_STATUS_ROW_CAP
} from './journal-domain-send-context-retained'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'

const TARGET = { sessionId: 'chat', epoch: 'epoch' }

function setupDb() {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,7)`).run()
  let sequence = 0
  let sendOrdinal = 0
  const insertSend = (
    messageId: string,
    options: {
      fence?: number
      handoverFence?: number | null
      state?: AgentJournalSubmission['dispatchState']
      submittedSequence?: number | null
    } = {}
  ) => {
    const itemId = agentJournalSubmissionKey(messageId)
    sequence += 1
    const seq = sequence
    sendOrdinal += 1
    const submittedSequence =
      options.submittedSequence === undefined ? seq : (options.submittedSequence ?? undefined)
    const submission: AgentJournalSubmission = {
      clientMessageId: messageId,
      fence: options.fence ?? 7,
      payloadFingerprint: 'fp',
      dispatchState: options.state ?? 'accepted',
      providerItemId: null,
      reason: null,
      submittedAt: seq,
      resolvedAt: seq,
      ...(submittedSequence === undefined ? {} : { submittedSequence })
    }
    const cols = journalDomainSubmissionColumns(submission, [])
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, TARGET, {
        item: {
          itemId,
          revision: 1,
          sequence: seq,
          observedAt: seq,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: messageId }] }
        },
        hidden: false,
        ownerFence: submission.fence
      })
      db.prepare(
        `INSERT INTO journal_submission_attempts(
          session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
          submitted_at,accepted_sequence,fingerprint,dispatch_state,dispatch_fence,signed_out,
          recovered,submitted_sequence,request_failure,steer_turn_item_id,stopped_history,
          covers_stopped_history,outline_json,codex_thread_id,codex_turn_id,queued,
          handover_fence,payload_json
        ) VALUES(?,?,?,?,?,1,?,?, ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, ?)`
      ).run(
        TARGET.sessionId,
        TARGET.epoch,
        messageId,
        seq,
        0,
        itemId,
        sendOrdinal,
        ...cols,
        options.handoverFence ?? null,
        JSON.stringify(submission)
      )
      db.prepare('UPDATE journal_chat_state SET last_sequence=? WHERE session_id=?').run(
        seq,
        TARGET.sessionId
      )
    })
  }
  const insertStatus = (id: string, body: Extract<AgentJournalItemBody, { kind: 'status' }>) => {
    sequence += 1
    const seq = sequence
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, TARGET, {
        item: { itemId: id, revision: 1, sequence: seq, observedAt: seq, body },
        hidden: false,
        ownerFence: 7
      })
      db.prepare('UPDATE journal_chat_state SET last_sequence=? WHERE session_id=?').run(
        seq,
        TARGET.sessionId
      )
    })
  }
  const check = (operationId: string, fence = 7) => {
    const scope = new JournalSqlScope(db, TARGET.sessionId, TARGET.epoch)
    const result = readJournalDomainSendContextRetained(scope, operationId, fence)
    return { result, examined: scope.work.rows }
  }
  return { db, insertSend, insertStatus, check }
}

describe('readJournalDomainSendContextRetained', () => {
  it('verifies the anchored send in O(1) without scanning subsequent sends', () => {
    const harness = setupDb()
    try {
      harness.insertSend('op-full')
      for (let i = 1; i <= 200; i += 1) {
        harness.insertSend(`op-followup-${i}`)
      }
      const { result, examined } = harness.check('op-full', 7)
      expect(result.retained).toBe(true)
      expect(result.cursor).toEqual({ epoch: 'epoch', sequence: 201 })
      // Only the anchored submission row and its opener item row are examined.
      expect(examined).toBeLessThanOrEqual(4)
    } finally {
      harness.db.close()
    }
  })

  it('rejects wrong fence, compaction, and /clear after the anchored send', () => {
    const harness = setupDb()
    try {
      // A compaction before the anchored send does not invalidate it.
      harness.insertStatus('before-compact', {
        kind: 'status',
        text: 'Compacted earlier',
        presentation: 'compaction'
      })
      harness.insertSend('op-full')
      expect(harness.check('op-full', 8).result.retained).toBe(false)
      expect(harness.check('op-full', 7).result.retained).toBe(true)

      // Refused compaction does not invalidate the held preamble.
      harness.insertStatus('skipped', {
        kind: 'status',
        text: 'Compaction skipped',
        presentation: 'compaction-skipped'
      })
      expect(harness.check('op-full', 7).result.retained).toBe(true)

      // Real compaction after the anchored send invalidates it.
      harness.insertStatus('after-compact', {
        kind: 'status',
        text: 'Context compacted',
        presentation: 'compaction'
      })
      expect(harness.check('op-full', 7).result.retained).toBe(false)

      // A new anchored send after compaction is retained until a /clear.
      harness.insertSend('op-full-2')
      expect(harness.check('op-full-2', 7).result.retained).toBe(true)
      harness.insertStatus('clear-1', {
        kind: 'status',
        text: 'Context cleared',
        contextClear: { operationId: 'clear-op', afterFence: 7, clearedAt: 10 }
      })
      expect(harness.check('op-full-2', 7).result.retained).toBe(false)
    } finally {
      harness.db.close()
    }
  })

  it('prefers handover_fence over dispatch_fence for late-settled sends', () => {
    const harness = setupDb()
    try {
      // Handed over at fence 7, late-settled at fence 8: does not vouch for fence 8's runtime.
      harness.insertSend('op-late', { fence: 8, handoverFence: 7 })
      expect(harness.check('op-late', 8).result.retained).toBe(false)
      expect(harness.check('op-late', 7).result.retained).toBe(true)
    } finally {
      harness.db.close()
    }
  })

  it('falls back to retained: false when status rows after the anchor exceed the cap', () => {
    const harness = setupDb()
    try {
      harness.insertSend('op-full')
      for (let i = 0; i <= SEND_CONTEXT_RETAINED_STATUS_ROW_CAP; i += 1) {
        harness.insertStatus(`notice-${i}`, { kind: 'status', text: 'notice' })
      }
      const { result } = harness.check('op-full', 7)
      expect(result.retained).toBe(false)
    } finally {
      harness.db.close()
    }
  })
})
