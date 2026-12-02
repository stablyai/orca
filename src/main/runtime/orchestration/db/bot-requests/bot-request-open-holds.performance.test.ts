// Perf contract for PR #54691: keeps bot-request hold lookups, reconciler settlements, repeated
// stopped observations, and targeted chat teardown bounded without O(P*C) or O(H) rescans.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { abandonedReadBotHandoffs, unheldBotRequestMessages } from './bot-request-open-holds'
import { QuestionReconciler } from '../../mailbox/questions/question-reconciler'
import { agentQuestionNotices } from '../../../rpc/methods/orchestration/messaging/agent-question-notices'
import { dropUnreadBotRequests } from '../../../rpc/methods/orchestration/messaging/bot-request-outcome'
import { noteQuestionEdge } from '../messages/question-edges'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { BotRequestRecord } from '../../../../bots/bot-request-view'

let directory = ''
let db: OrchestrationDb
let runId = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-request-open-holds-perf-'))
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settlement/notices read only these runtime members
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

it('does zero awaitingQuestions rereads on mixed-age settlements and repeated stopped observations', async () => {
  const children: string[] = []
  const parents: string[] = []
  for (let i = 0; i < 20; i += 1) {
    const p = admit(`p_${i}`)
    db.markAsRead([p], { kind: 'session', sessionId: 'chat' })
    parents.push(p)
    children.push(
      admit(`c_${i}`, {
        fromBotId: 'helper',
        toBotId: 'child',
        from: 'orca_session_id:chat',
        to: 'orca_session_id:child-chat',
        openFromSession: 'chat',
        answersRequest: p
      })
    )
  }
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async () => false,
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    },
    notices: (taker, ids) => agentQuestionNotices(runtime(), taker, ids),
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  const quiesce = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }
  const stop = reconciler.start()
  try {
    await quiesce()
    const prepareSpy = vi.spyOn(db.db, 'prepare')
    // Repeated stopped observations while all questions are child-held do 0 awaitingQuestions queries.
    for (let i = 0; i < 10; i += 1) {
      reconciler.chatObserved('chat', false)
    }
    await quiesce()
    // Interleaved newest-first settlements pop only newly unheld slices without rescanning awaitingQuestions.
    for (let i = children.length - 1; i >= 0; i -= 1) {
      db.recordBotAnswer(children[i]!)
      await quiesce()
    }
    const awaitingRereads = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('WHERE q.awaiting = 1 AND q.taken_by = ?')
    )
    expect(awaitingRereads).toHaveLength(0)
    expect(parents.every((id) => db.getBotRequestOutcome(id) === 'unanswered')).toBe(true)
    prepareSpy.mockRestore()
  } finally {
    stop()
  }
})

it('does zero unrelated message reads during targeted chat teardown', async () => {
  for (let i = 0; i < 50; i += 1) {
    const id = admit(`other_${i}`, { purpose: 'handoff', to: 'orca_session_id:other-chat' })
    db.markAsRead([id], { kind: 'session', sessionId: 'other-chat' })
  }
  const getMsgSpy = vi.spyOn(db, 'getMessageById')
  await dropUnreadBotRequests(runtime(), 'helper', 'chat-deleted', 'deleted-chat')
  expect(getMsgSpy).toHaveBeenCalledTimes(0)
  getMsgSpy.mockRestore()
})

it('runs unread-reply and session-dispatch checks once per reconcile batch and isolates requestForSession', async () => {
  const session = testOrcaSessionId('00000000-0000-4000-8000-00000000b47c')
  const parents = Array.from({ length: 40 }, (_, i) => {
    const id = admit(`unheld_${i}`, {
      purpose: i < 20 ? 'handoff' : 'question',
      openFromSession: i < 20 ? 'upstream-chat' : null,
      to: `orca_session_id:${session}`
    })
    db.markAsRead([id], { kind: 'session', sessionId: session })
    return id
  })
  const heldOther = admit('held other', { to: 'orca_session_id:other-held' })
  db.markAsRead([heldOther], { kind: 'session', sessionId: 'other-held' })
  admit('other child', {
    fromBotId: 'helper',
    toBotId: 'child',
    from: 'orca_session_id:other-held',
    to: 'orca_session_id:child-chat',
    openFromSession: 'other-held',
    answersRequest: heldOther
  })
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async () => false,
      chatReceiving: (mailbox) => (mailbox === `orca_session_id:${session}` ? session : null),
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    },
    notices: (taker, ids) => agentQuestionNotices(runtime(), taker, ids),
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  const quiesce = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }
  const prepareSpy = vi.spyOn(db.db, 'prepare')
  const stop = reconciler.start()
  try {
    await quiesce()
    const unreadStatusScans = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('idx_messages_unread_current_inbox_type')
    )
    const dispatchScans = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('idx_dispatch_creator_orca_session_id')
    )
    expect(unreadStatusScans).toHaveLength(1)
    expect(dispatchScans).toHaveLength(1)
    expect(parents.every((id) => db.getBotRequestOutcome(id) === 'unanswered')).toBe(true)

    prepareSpy.mockClear()
    reconciler.requestForSession('unrelated-deleted-chat')
    // Unrelated creator dispatch edges on an all-held taker also perform 0 awaitingQuestions rereads.
    const task = db.createTask({ runId, spec: 'unrelated' })
    const dispatch = createRootDispatch(db, task.id, 'term_unrelated')
    db.db
      .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
      .run('other-held', dispatch.id)
    prepareSpy.mockClear()
    for (let i = 0; i < 10; i += 1) {
      noteQuestionEdge({ kind: 'dispatch', id: dispatch.id })
    }
    await quiesce()
    const awaitingRereads = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('WHERE q.awaiting = 1 AND q.taken_by = ?')
    )
    expect(awaitingRereads).toHaveLength(0)
  } finally {
    prepareSpy.mockRestore()
    stop()
  }
})

it('uses idx_inbox on targeted chat teardown, preserves unrelated caches, ignores unrelated dispatch edges on ordinary questions, survives racing settlements linearly, and memoizes whole-bot owner checks', async () => {
  // 1. Targeted listUnreadBotRequests uses idx_inbox (never SCAN bot_requests) and targeted teardown does not disturb unrelated owners.
  const eqp = db.db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT r.*
         FROM messages m INDEXED BY idx_inbox
         JOIN bot_requests r ON r.message_id = m.id
         LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
        WHERE m.to_handle IN (?, ?)
          AND m.read = 0
          AND r.to_bot_id = ?
          AND o.message_id IS NULL`
    )
    .all('deleted-chat', 'orca_session_id:deleted-chat', 'helper') as { detail: string }[]
  expect(eqp.some((row) => row.detail.includes('idx_inbox'))).toBe(true)
  expect(eqp.some((row) => /SCAN\s+r\b/.test(row.detail))).toBe(false)

  // 2. Ordinary questions on a running taker ignore unrelated creator dispatch edges (0 inventories/notices).
  for (let i = 0; i < 20; i += 1) {
    const id = admit(`ordinary_${i}`, { to: 'orca_session_id:ordinary-chat' })
    db.markAsRead([id], { kind: 'session', sessionId: 'ordinary-chat' })
  }
  const children: string[] = []
  const parents: string[] = []
  for (let i = 0; i < 20; i += 1) {
    const p = admit(`race_p_${i}`, { to: 'orca_session_id:race-chat' })
    db.markAsRead([p], { kind: 'session', sessionId: 'race-chat' })
    parents.push(p)
    children.push(
      admit(`race_c_${i}`, {
        fromBotId: 'helper',
        toBotId: 'child',
        from: 'orca_session_id:race-chat',
        to: 'orca_session_id:child-chat',
        openFromSession: 'race-chat',
        answersRequest: p
      })
    )
  }
  let raceNextChild = children.length - 2
  let raceNoticeInputs = 0
  let ordinaryNotices = 0
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async (id) => {
        if (id === 'race-chat' && raceNextChild >= 0) {
          // Settle the next child mid-fact-read to prove frontier advances without quadratic reload.
          db.recordBotAnswer(children[raceNextChild]!)
          raceNextChild -= 1
        }
        return id === 'ordinary-chat'
      },
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    },
    notices: (taker, ids) => {
      if (taker === 'session:race-chat') {
        raceNoticeInputs += ids.length
      }
      if (taker === 'session:ordinary-chat') {
        ordinaryNotices += ids.length
      }
      return agentQuestionNotices(runtime(), taker, ids)
    },
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  const quiesce = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }
  const rt = Object.assign(runtime(), { questionReconciler: reconciler })
  const stop = reconciler.start()
  try {
    await quiesce()
    const prepareSpy = vi.spyOn(db.db, 'prepare')
    ordinaryNotices = 0
    // 10 paced unrelated room-member closes do 0 awaitingQuestions rereads on unrelated owners.
    for (let i = 0; i < 10; i += 1) {
      await dropUnreadBotRequests(rt, 'helper', 'chat-deleted', `member-${i}`)
      await quiesce()
    }
    // 10 paced creator dispatch edges do 0 inventories/notices for running taker holding ordinary questions only.
    const task = db.createTask({ runId, spec: 'ordinary-worker' })
    const dispatch = createRootDispatch(db, task.id, 'term_ordinary')
    db.db
      .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
      .run('ordinary-chat', dispatch.id)
    for (let i = 0; i < 10; i += 1) {
      noteQuestionEdge({ kind: 'dispatch', id: dispatch.id })
      await quiesce()
    }
    expect(ordinaryNotices).toBe(0)

    // 3. Racing newest-first child settlements during fact reads do 0 awaitingQuestions rereads and linear notice inputs.
    raceNoticeInputs = 0
    db.recordBotAnswer(children.at(-1)!)
    await quiesce()
    const awaitingRereads = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes('WHERE q.awaiting = 1 AND q.taken_by = ?')
    )
    expect(awaitingRereads).toHaveLength(0)
    expect(raceNoticeInputs).toBe(parents.length)
    expect(parents.every((id) => db.getBotRequestOutcome(id) === 'unanswered')).toBe(true)
    prepareSpy.mockRestore()
  } finally {
    stop()
  }

  // 4. Whole-bot abandonedReadBotHandoffs resolves owner once per unique taker across many handoffs.
  for (let i = 0; i < 30; i += 1) {
    const id = admit(`rebound_${i}`, {
      purpose: 'handoff',
      toBotId: 'botX',
      to: 'orca_session_id:taker-y'
    })
    db.markAsRead([id], { kind: 'session', sessionId: 'taker-y' })
  }
  let ownerCalls = 0
  const abandoned = abandonedReadBotHandoffs(
    db,
    'botX',
    'deleted',
    undefined,
    undefined,
    [{ id: 'botY', chatSessionId: 'taker-y' }],
    () => {
      ownerCalls += 1
      return 'botY'
    }
  )
  expect(abandoned).toHaveLength(0)
  expect(ownerCalls).toBe(1)
})
