import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { unheldBotRequestMessages } from './bot-request-open-holds'
import { QuestionReconciler } from '../../mailbox/questions/question-reconciler'
import { agentQuestionNotices } from '../../../rpc/methods/orchestration/messaging/agent-question-notices'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { BotRequestRecord } from '../../../../bots/bot-request-view'

let directory = ''
let db: OrchestrationDb
let runId = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-request-open-holds-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  runId = db.createRun({
    objective: 'asker',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-00000000a5c0')
  }).id
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

const runtime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: question notices read only these runtime members
  ({
    getOrchestrationDb: () => db,
    bots: { list: () => [] },
    readMachineName: () => 'Receiving computer',
    orchestrationSenderNames: {
      sender: () => ({ name: 'Helper', party: { orcaSessionId: null } })
    },
    getLiveTerminalPaneKey: () => null,
    ensureStructuredAgentSessionHost: async () => {},
    notifyMessageArrived: () => {}
  }) as never

function admit(
  subject: string,
  {
    purpose = 'question',
    fromBotId = 'asker',
    toBotId = 'helper',
    from = `run:${runId}`,
    to = 'orca_session_id:chat',
    openFromSession = null,
    answersRequest
  }: {
    purpose?: 'handoff' | 'question'
    fromBotId?: string
    toBotId?: string
    from?: string
    to?: string
    openFromSession?: string | null
    answersRequest?: string
  } = {}
): string {
  const record: BotRequestRecord = {
    fromBotId,
    fromBotName: fromBotId,
    toBotId,
    toBotName: toBotId,
    purpose,
    depth: openFromSession ? 2 : 1,
    askers: [],
    request: null,
    conversation: null,
    ...(answersRequest ? { answersRequest } : {})
  }
  const res = db.admitBotRequest({
    rootKey: subject,
    openFromSession,
    fromBotId,
    toBotId,
    purpose,
    depth: record.depth,
    record: JSON.stringify(record),
    message: { from, to, subject, type: purpose, ...(openFromSession ? {} : { runId }) }
  })
  if (res.kind !== 'sent') {
    throw new Error(`not admitted: ${res.kind}`)
  }
  return res.message.id
}

function makeReconciler(
  noticesSpy: (taker: string, ids: readonly string[]) => ReturnType<typeof agentQuestionNotices>,
  running: () => boolean = () => false
) {
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async () => running(),
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    },
    notices: noticesSpy,
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  const quiesce = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }
  return { reconciler, quiesce }
}

it('uses partial indexes with no table scans past 10k settled requests', () => {
  const insertMsg = db.db.prepare(
    `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, type)
     VALUES (?, ?, 'orca_session_id:chat', 'orca_session_id:child-chat', 'settled', 'handoff')`
  )
  const insertReq = db.db.prepare(
    `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record, open_from_session)
     VALUES (?, ?, 'helper', 'child', 'handoff', 1, '{}', NULL)`
  )
  const insertOut = db.db.prepare(
    `INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')`
  )
  db.db.exec('BEGIN IMMEDIATE')
  for (let i = 0; i < 10_000; i += 1) {
    const id = `msg_settled_${i}`
    insertMsg.run(id, runId)
    insertReq.run(id, id)
    insertOut.run(id)
  }
  db.db.exec('COMMIT')

  const openPlan = db.db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT r.open_sequence AS seq
         FROM bot_requests r INDEXED BY idx_bot_requests_open_from_session
         CROSS JOIN messages m ON m.id = r.message_id
         LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
        WHERE r.open_from_session = ?1 AND o.message_id IS NULL
        ORDER BY r.open_sequence DESC LIMIT 1`
    )
    .all('chat')
    .map((row) => String(row.detail))
  expect(openPlan[0]).toMatch(/SEARCH r USING INDEX idx_bot_requests_open_from_session/)
  expect(openPlan.some((line) => line.includes('SCAN'))).toBe(false)

  const unreadPlan = db.db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT 1
         FROM messages m INDEXED BY idx_messages_unread_current_inbox
         CROSS JOIN messages req ON req.id = COALESCE(
           CASE
             WHEN json_valid(m.payload) THEN COALESCE(
               json_extract(m.payload, '$.requestId'),
               json_extract(m.payload, '$.botRequestNotice.requestId')
             )
           END,
           m.thread_id
         )
         CROSS JOIN bot_requests br ON br.message_id = req.id
        WHERE m.to_handle = ?1 AND m.read = 0 AND m.delivery_contract = 'current_delivery'
          AND m.sequence > ?2 AND m.type = 'status'
          AND req.from_handle IN (?1) AND req.sequence > ?2
          AND br.purpose IN ('handoff', 'question')
        LIMIT 1`
    )
    .all('orca_session_id:chat', 0)
    .map((row) => String(row.detail))
  expect(unreadPlan[0]).toMatch(/SEARCH m USING INDEX idx_messages_unread_current_inbox/)
  expect(unreadPlan.some((line) => line.includes('idx_thread'))).toBe(false)
  expect(unreadPlan.some((line) => line.includes('SCAN'))).toBe(false)

  const handoffPlan = db.db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT r.* FROM bot_requests r INDEXED BY idx_bot_requests_open_handoff_to_bot
       CROSS JOIN messages m ON m.id = r.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.open_handoff_to_bot = ? AND m.read = 1 AND o.message_id IS NULL`
    )
    .all('helper')
    .map((row) => String(row.detail))
  expect(handoffPlan[0]).toMatch(
    /SEARCH r USING INDEX idx_bot_requests_open_handoff_to_bot \(open_handoff_to_bot=\?\)/
  )
  expect(handoffPlan.some((line) => line.includes('SCAN'))).toBe(false)
  expect(db.hasOpenOutgoingLocalBotRequest('chat', 0, true)).toBe(false)
})

it('heals downgrade-settled open_from_session and open_handoff_to_bot markers on reopen', () => {
  const dbPath = join(directory, 'reopen.db')
  const first = new OrchestrationDb(dbPath)
  try {
    first.db.exec('BEGIN IMMEDIATE')
    for (let i = 0; i < 500; i += 1) {
      const id = `msg_downgrade_${i}`
      first.db
        .prepare(
          `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, type)
           VALUES (?, 'run_legacy_local', 'orca_session_id:chat', 'orca_session_id:child', 's', 'handoff')`
        )
        .run(id)
      const seq = (
        first.db.prepare('SELECT sequence FROM messages WHERE id = ?').get(id) as {
          sequence: number
        }
      ).sequence
      first.db
        .prepare(
          `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record, open_from_session, open_sequence, open_handoff_to_bot)
           VALUES (?, ?, 'helper', 'child', 'handoff', 1, '{}', 'chat', ?, 'child')`
        )
        .run(id, id, seq)
      first.db
        .prepare("INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')")
        .run(id)
    }
    first.db.exec('COMMIT')
  } finally {
    first.close()
  }

  const reopened = new OrchestrationDb(dbPath)
  try {
    expect(
      reopened.db
        .prepare(
          'SELECT COUNT(*) AS count FROM bot_requests WHERE open_from_session IS NOT NULL OR open_handoff_to_bot IS NOT NULL'
        )
        .get()
    ).toEqual({ count: 0 })
    expect(reopened.latestOpenOutgoingLocalBotRequestSequence('chat')).toBeNull()
  } finally {
    reopened.close()
  }
})

it('shares one hold lookup per turn across many open parent handoffs', () => {
  const parents = Array.from({ length: 50 }, (_, i) => admit(`batch ${i}`, { purpose: 'handoff' }))
  for (let i = 0; i < 50; i += 1) {
    db.insertMessage({
      from: 'orca_session_id:other',
      to: 'orca_session_id:chat',
      subject: `unrelated ${i}`,
      body: 'fyi',
      type: 'status',
      threadId: `unrelated_${i}`
    })
  }
  const holdSpy = vi.spyOn(db, 'latestOutgoingLocalBotRequestHoldSequence')
  const unheld = unheldBotRequestMessages(db, 'chat', parents)
  expect(unheld).toHaveLength(50)
  expect(holdSpy).toHaveBeenCalledTimes(1)
  holdSpy.mockRestore()
})

it('skips older child settlements in QuestionReconciler even when a newer unheld question is awaiting', async () => {
  const olderParents = Array.from({ length: 30 }, (_, i) => {
    const id = admit(`older ${i}`)
    db.markAsRead([id], { kind: 'session', sessionId: 'chat' })
    return id
  })
  const olderChildren = Array.from({ length: 30 }, (_, i) =>
    admit(`older child ${i}`, {
      fromBotId: 'helper',
      toBotId: 'child',
      from: 'orca_session_id:chat',
      to: 'orca_session_id:child-chat',
      openFromSession: 'chat',
      answersRequest: olderParents[0]
    })
  )
  const newestChild = admit('newest child', {
    fromBotId: 'helper',
    toBotId: 'child',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    openFromSession: 'chat',
    answersRequest: olderParents[0]
  })
  const newerQuestion = admit('newer while running')
  db.markAsRead([newerQuestion], { kind: 'session', sessionId: 'chat' })

  let running = true
  const noticesSpy = vi.fn((taker: string, ids: readonly string[]) =>
    agentQuestionNotices(runtime(), taker, ids)
  )
  const { reconciler, quiesce } = makeReconciler(noticesSpy, () => running)
  const stop = reconciler.start()
  try {
    await quiesce()
    expect(noticesSpy).toHaveBeenCalledTimes(1)
    expect(noticesSpy).toHaveBeenCalledWith('session:chat', [newerQuestion])
    noticesSpy.mockClear()

    for (const child of olderChildren) {
      db.recordBotAnswer(child)
    }
    await quiesce()
    expect(noticesSpy).not.toHaveBeenCalled()

    running = false
    db.recordBotAnswer(newestChild)
    await quiesce()
    expect(noticesSpy).toHaveBeenCalledTimes(1)
    expect(olderParents.every((id) => db.getBotRequestOutcome(id) === 'unanswered')).toBe(true)
    expect(db.getBotRequestOutcome(newerQuestion)).toBe('unanswered')
  } finally {
    stop()
  }
})

it('skips awaitingQuestions rereads on newest-first child settlements until the final child settles', async () => {
  const parents = Array.from({ length: 30 }, (_, i) => {
    const id = admit(`nf ${i}`)
    db.markAsRead([id], { kind: 'session', sessionId: 'chat' })
    return id
  })
  const children = Array.from({ length: 30 }, (_, i) =>
    admit(`nf child ${i}`, {
      fromBotId: 'helper',
      toBotId: 'child',
      from: 'orca_session_id:chat',
      to: 'orca_session_id:child-chat',
      openFromSession: 'chat',
      answersRequest: parents[0]
    })
  )
  const noticesSpy = vi.fn((taker: string, ids: readonly string[]) =>
    agentQuestionNotices(runtime(), taker, ids)
  )
  const { reconciler, quiesce } = makeReconciler(noticesSpy)
  const stop = reconciler.start()
  try {
    await quiesce()
    expect(noticesSpy).not.toHaveBeenCalled()
    const prepareSpy = vi.spyOn(db.db, 'prepare')
    for (let i = children.length - 1; i >= 1; i -= 1) {
      db.recordBotAnswer(children[i]!)
      await quiesce()
    }
    const awaitingRereads = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('WHERE q.awaiting = 1')
    )
    expect(awaitingRereads).toHaveLength(0)
    expect(noticesSpy).not.toHaveBeenCalled()
    prepareSpy.mockRestore()

    db.recordBotAnswer(children[0]!)
    await quiesce()
    expect(noticesSpy).toHaveBeenCalledTimes(1)
    expect(parents.every((id) => db.getBotRequestOutcome(id) === 'unanswered')).toBe(true)
  } finally {
    stop()
  }
})
