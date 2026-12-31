// Guards #89286: journal-only cuts preserve earlier stopped prompts and scope flag clears by
// (session_id, epoch); portable fallback fails closed when an earlier rejected send precedes target,
// clears covers_stopped_history on removed carriers, and rejects contradictory or hidden suffix rows.
import { afterEach, beforeEach, expect, it } from 'vitest'
import type Database from '../../../sqlite/sync-database'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { runJournalTransaction } from '../database/journal-database'
import { applyJournalDomainDispatchCommand } from '../dispatch/journal-domain-dispatch-command'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { journalDomainStoppedHistoryInputs } from '../stops/journal-domain-stopped-inputs'
import { previewJournalDatabase } from '../items/journal-preview-rows.test-support'
import { planJournalDomainRewindCut } from './journal-domain-rewind-cut'
import { removeJournalDomainRewindSuffix } from './journal-domain-rewind-removal'
import { readJournalDomainRewindTarget } from './journal-domain-rewind-target'

let db: Database.Database
beforeEach(() => {
  db = previewJournalDatabase()
})
afterEach(() => db.close())

const scope = (sessionId = 'chat', epoch = 'epoch') => new JournalSqlScope(db, sessionId, epoch)
const planFor = (itemId: string, provider = 'codex', nativeId = '', portable = false) =>
  planJournalDomainRewindCut(scope(), { itemId, provider, nativeId, portable })
const remove = (plan: NonNullable<ReturnType<typeof planFor>>, sequence: number) =>
  runJournalTransaction(db, () =>
    removeJournalDomainRewindSuffix(scope(), plan.membership, 0, sequence, 0, undefined)
  )
const codexKey = (turnId: string, threadId = 'thread-1') =>
  agentJournalItemKey({ provider: 'codex', threadId, turnId, ordinal: 0 })

function insertWithdrawn(
  sessionId: string,
  epoch: string,
  id: string,
  seq: number,
  ordinal: number,
  overrides: Partial<AgentJournalSubmission> = {},
  cols: { echoObserved?: number; queued?: number; hidden?: boolean } = {}
) {
  const itemId = agentJournalSubmissionKey(id)
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: id }]
  }
  const sub: AgentJournalSubmission = {
    clientMessageId: id,
    fence: 1,
    payloadFingerprint: `fp-${id}`,
    dispatchState: 'rejected',
    providerItemId: null,
    ...agentSessionFailureWords(agentSessionFailureFact('cancelled', { neverReachedAgent: true }), {
      surface: 'rejection'
    }),
    submittedAt: seq * 1_000,
    acceptedSequence: seq,
    submittedSequence: seq,
    resolvedAt: seq * 1_000 + 50,
    origin: 'client',
    source: { kind: 'user' },
    ...overrides
  }
  writeJournalDomainCurrentItem(
    db,
    { sessionId, epoch },
    {
      item: {
        itemId,
        revision: 1,
        sequence: seq,
        sequenceIndex: 0,
        observedAt: seq * 1_000,
        turnScope: { kind: 'thread' },
        body
      },
      ordinal,
      hidden: cols.hidden ?? false,
      ownerFence: 1
    }
  )
  db.prepare(`INSERT INTO journal_submission_attempts(
    session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
    submitted_at,accepted_sequence,submitted_sequence,stopped_history,fingerprint,dispatch_state,
    queued,echo_observed,admitted_personal,admission_body_json,payload_json
  ) VALUES(?,?,?,?,0,1,?,?,?,?,?,1,?,'rejected',?,?,1,?,?)`).run(
    sessionId,
    epoch,
    id,
    seq,
    itemId,
    ordinal,
    sub.submittedAt,
    sub.acceptedSequence ?? null,
    sub.submittedSequence ?? null,
    sub.payloadFingerprint,
    cols.queued ?? 0,
    cols.echoObserved ?? 0,
    JSON.stringify(body),
    JSON.stringify(sub)
  )
  return itemId
}

function insertAcceptedTurn(
  id: string,
  turnId: string,
  seq: number,
  carries: readonly string[] = []
) {
  const itemId = agentJournalSubmissionKey(id)
  const providerKey = codexKey(turnId)
  const turnItemId = `turn-${turnId}`
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: id }]
  }
  const sub: AgentJournalSubmission = {
    clientMessageId: id,
    fence: 1,
    payloadFingerprint: `fp-${id}`,
    dispatchState: 'accepted',
    providerItemId: providerKey,
    reason: null,
    submittedAt: seq * 1_000,
    acceptedSequence: seq,
    submittedSequence: seq,
    resolvedAt: seq * 1_000 + 20,
    origin: 'client',
    source: { kind: 'user' }
  }
  writeJournalDomainCurrentItem(
    db,
    { sessionId: 'chat', epoch: 'epoch' },
    {
      item: {
        itemId,
        revision: 1,
        sequence: seq,
        sequenceIndex: 0,
        observedAt: seq * 1_000,
        turnScope: { kind: 'turn', turnItemId },
        body
      },
      ordinal: seq,
      hidden: false,
      ownerFence: 1
    }
  )
  writeJournalDomainCurrentItem(
    db,
    { sessionId: 'chat', epoch: 'epoch' },
    {
      item: {
        itemId: turnItemId,
        revision: 1,
        sequence: seq + 1,
        sequenceIndex: 0,
        observedAt: (seq + 1) * 1_000,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'turn',
          turnId,
          userItemId: providerKey,
          state: 'completed',
          outcome: 'success',
          completedAt: (seq + 1) * 1_000
        }
      },
      ordinal: seq + 1,
      hidden: false,
      ownerFence: 1
    }
  )
  db.prepare(`INSERT INTO journal_submission_attempts(
    session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
    submitted_at,accepted_sequence,submitted_sequence,covers_stopped_history,fingerprint,
    dispatch_state,queued,admitted_personal,admission_body_json,facts_json,payload_json
  ) VALUES('chat','epoch',?,?,0,1,?,?,?,?,?,?,?,'accepted',0,1,?,?,?)`).run(
    id,
    seq,
    itemId,
    seq,
    sub.submittedAt,
    seq,
    seq,
    Number(carries.length > 0),
    sub.payloadFingerprint,
    JSON.stringify(body),
    JSON.stringify({
      admission: {},
      handover: null,
      handoverPlace: null,
      carries,
      rejection: null,
      presentationMember: false,
      normalizedHandOff: false,
      ended: false
    }),
    JSON.stringify(sub)
  )
  return itemId
}

function handoverCarried(id: string, seq: number): string[] | null {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'next' }]
  }
  const itemId = agentJournalSubmissionKey(id)
  const sub: AgentJournalSubmission = {
    clientMessageId: id,
    fence: 1,
    payloadFingerprint: `fp-${id}`,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    submittedAt: seq * 1_000,
    acceptedSequence: seq,
    submittedSequence: seq,
    resolvedAt: null,
    origin: 'client',
    source: { kind: 'user' }
  }
  let carried: string[] | null = null
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(
      db,
      { sessionId: 'chat', epoch: 'epoch' },
      {
        item: {
          itemId,
          revision: 1,
          sequence: seq,
          sequenceIndex: 0,
          observedAt: seq * 1_000,
          turnScope: { kind: 'thread' },
          body
        },
        ordinal: seq,
        hidden: false,
        ownerFence: 1
      }
    )
    db.prepare(`INSERT INTO journal_submission_attempts(
      session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
      submitted_at,accepted_sequence,submitted_sequence,fingerprint,dispatch_state,queued,
      admitted_personal,admission_body_json,payload_json
    ) VALUES('chat','epoch',?,?,0,1,?,?,?,?,?,?,'pending',0,1,?,?)`).run(
      id,
      seq,
      itemId,
      seq,
      sub.submittedAt,
      seq,
      seq,
      sub.payloadFingerprint,
      JSON.stringify(body),
      JSON.stringify(sub)
    )
    const res = applyJournalDomainDispatchCommand(
      db,
      { sessionId: 'chat', epoch: 'epoch' },
      {
        kind: 'handover',
        input: { clientMessageId: id, fence: 1, turnScope: { kind: 'thread' }, body }
      },
      seq * 1_000 + 10
    )
    expect(res.value && 'carried' in res.value).toBe(true)
    if (!res.value || !('carried' in res.value)) {
      throw new Error('handover did not return a carried payload')
    }
    carried = res.value.carried?.messages.map((m) => m.clientMessageId) ?? null
  })
  return carried
}

function seedStoppedPair() {
  let idA = ''
  let idB = ''
  let stopNoteId = ''
  runJournalTransaction(db, () => {
    idA = insertWithdrawn('chat', 'epoch', 'stopped-a', 1, 1)
    idB = insertWithdrawn('chat', 'epoch', 'stopped-b', 2, 2)
    stopNoteId = agentJournalSubmissionKey('stop:1')
    writeJournalDomainCurrentItem(
      db,
      { sessionId: 'chat', epoch: 'epoch' },
      {
        item: {
          itemId: stopNoteId,
          revision: 1,
          sequence: 3,
          sequenceIndex: 0,
          observedAt: 3_000,
          turnScope: { kind: 'thread' },
          body: { kind: 'status', tone: 'neutral', text: 'Cancellation requested.' }
        },
        ordinal: 3,
        hidden: false,
        ownerFence: 1
      }
    )
  })
  return { idA, idB, stopNoteId }
}

it('cuts cold and warm withdrawn prompts as journalOnly and carries A once after rewinding B', () => {
  const { idB, stopNoteId } = seedStoppedPair()
  expect(planFor(idB)?.cut).toEqual({ floor: 0, providerItemId: idB, journalOnly: true })
  const warmPlan = planFor(idB, 'codex', 'thread-1')
  expect(warmPlan?.cut).toEqual({ floor: 0, providerItemId: idB, journalOnly: true })
  expect(remove(warmPlan!, 4).removedItemIds).toEqual([idB, stopNoteId])
  expect(journalDomainStoppedHistoryInputs(scope(), '').map((e) => e.clientMessageId)).toEqual([
    'stopped-a'
  ])
  expect(handoverCarried('next-1', 5)).toEqual(['stopped-a'])
  expect(
    db
      .prepare(
        'SELECT item_id FROM journal_item_tombstones WHERE session_id=? AND epoch=? ORDER BY item_id'
      )
      .all('chat', 'epoch')
      .map((r) => String(r.item_id))
  ).toEqual([idB, stopNoteId].sort())
})

it('clears A, B, and trailing stop note when rewinding A directly', () => {
  const { idA, idB, stopNoteId } = seedStoppedPair()
  const planA = planFor(idA)
  expect(planA?.cut).toEqual({ floor: 0, providerItemId: idA, journalOnly: true })
  expect(remove(planA!, 4).removedItemIds).toEqual([idA, idB, stopNoteId])
  expect(journalDomainStoppedHistoryInputs(scope(), '')).toEqual([])
  expect(handoverCarried('next-1', 5)).toBeNull()
})

it('scopes stopped_history=0 strictly by (session_id, epoch) across session and epoch collisions', () => {
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence) VALUES('chat-b','workspace','epoch',100,1)`
  ).run()
  let itemA = ''
  runJournalTransaction(db, () => {
    itemA = insertWithdrawn('chat', 'epoch', 'shared-msg', 1, 1)
    insertWithdrawn('chat-b', 'epoch', 'shared-msg', 1, 1)
    insertWithdrawn('chat', 'epoch-2', 'shared-msg', 1, 1)
  })
  remove(planFor(itemA)!, 2)
  const flag = (s: string, e: string) =>
    Number(
      db
        .prepare(
          'SELECT stopped_history FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND message_id=?'
        )
        .get(s, e, 'shared-msg')?.stopped_history
    )
  expect([flag('chat', 'epoch'), flag('chat-b', 'epoch'), flag('chat', 'epoch-2')]).toEqual([
    0, 1, 1
  ])
})

it('fails closed on portable B after A and C, and clears both stopped/covers flags on valid portable fallback', () => {
  let idT0 = ''
  let idA = ''
  let idB = ''
  runJournalTransaction(db, () => {
    idT0 = insertAcceptedTurn('turn-0', 't0', 1)
    idA = insertWithdrawn('chat', 'epoch', 'stopped-a', 3, 3)
    idB = insertWithdrawn('chat', 'epoch', 'stopped-b', 4, 4)
    insertAcceptedTurn('turn-c', 'tc', 5, ['stopped-a', 'stopped-b'])
  })
  expect(planFor(idB, 'codex', 'thread-1', false)).toBeNull()
  expect(planFor(idB, 'acp', '', true)).toBeNull()
  const planA = planFor(idA, 'acp', '', true)
  expect(planA?.cut).toEqual({ floor: 0, providerItemId: idA, freshSession: true })
  remove(planA!, 7)
  expect(
    db
      .prepare('SELECT item_id FROM journal_items WHERE session_id=? AND epoch=? ORDER BY sequence')
      .all('chat', 'epoch')
      .map((r) => String(r.item_id))
  ).toEqual([idT0, 'turn-t0'])
  const flags = db
    .prepare(
      'SELECT message_id,stopped_history,covers_stopped_history FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND message_id IN (?,?,?) ORDER BY message_id'
    )
    .all('chat', 'epoch', 'stopped-a', 'stopped-b', 'turn-c')
    .map((r) => [String(r.message_id), Number(r.stopped_history), Number(r.covers_stopped_history)])
  expect(flags).toEqual([
    ['stopped-a', 0, 0],
    ['stopped-b', 0, 0],
    ['turn-c', 0, 0]
  ])
  expect(handoverCarried('after-rewind', 8)).toBeNull()
})

it('rejects contradictory, hidden, missing-sequence, tie-ordinal, and ineligible rejected targets', () => {
  let targetId = ''
  runJournalTransaction(db, () => {
    targetId = insertWithdrawn('chat', 'epoch', 'stopped-1', 1, 1)
    insertWithdrawn('chat', 'epoch', 'echoed', 2, 2, {}, { echoObserved: 1 })
  })
  expect(planFor(targetId)).toBeNull()
  db.prepare('DELETE FROM journal_submission_attempts WHERE message_id=?').run('echoed')
  db.prepare('DELETE FROM journal_items WHERE item_id=?').run(agentJournalSubmissionKey('echoed'))
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(
      db,
      { sessionId: 'chat', epoch: 'epoch' },
      {
        item: {
          itemId: codexKey('u-hid', 't1'),
          revision: 1,
          sequence: 3,
          sequenceIndex: 0,
          observedAt: 3_000,
          turnScope: { kind: 'thread' },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hidden' }] }
        },
        ordinal: 3,
        hidden: true,
        ownerFence: 1
      }
    )
  })
  expect(planFor(targetId)).toBeNull()
  db.prepare('DELETE FROM journal_items WHERE sequence=3').run()
  db.prepare(
    `INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,queued,payload_json) VALUES('chat','epoch','no-seq',5,0,1,'orca:no-seq',5,5000,'fp','accepted',0,'{}')`
  ).run()
  expect(planFor(targetId)).toBeNull()
  db.prepare('DELETE FROM journal_submission_attempts WHERE message_id=?').run('no-seq')
  db.prepare(
    `INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,queued,payload_json) VALUES('chat','epoch','bare-rej',5,0,1,'orca:bare-rej',5,5000,'fp','rejected',0,'{}')`
  ).run()
  expect(planFor(targetId)).toBeNull()
  db.prepare('DELETE FROM journal_submission_attempts WHERE message_id=?').run('bare-rej')
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(
      db,
      { sessionId: 'chat', epoch: 'epoch' },
      {
        item: {
          itemId: codexKey('tie', 't1'),
          revision: 1,
          sequence: 1,
          sequenceIndex: 0,
          observedAt: 1_000,
          turnScope: { kind: 'thread' },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'tie' }] }
        },
        ordinal: 0,
        hidden: false,
        ownerFence: 1
      }
    )
  })
  expect(planFor(targetId)).toBeNull()
  let ids: string[] = []
  runJournalTransaction(db, () => {
    ids = [
      insertWithdrawn('chat', 'epoch', 'queued-r', 10, 10, {}, { queued: 1 }),
      insertWithdrawn('chat', 'epoch', 'answered-r', 11, 11, {
        answeredInTurn: { via: 'start', turnItemId: 't-1' }
      }),
      insertWithdrawn('chat', 'epoch', 'kept-r', 12, 12, { keptAsQueuedMessageId: 'card-1' }),
      insertWithdrawn('chat', 'epoch', 'empty-prov', 13, 13, { providerItemId: '' })
    ]
  })
  for (const id of ids) {
    expect(readJournalDomainRewindTarget(scope(), id).eligible).toBe(false)
    expect(planFor(id, 'acp', '', true)).toBeNull()
  }
})
