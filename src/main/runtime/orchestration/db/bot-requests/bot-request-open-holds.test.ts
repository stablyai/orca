import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { abandonedReadBotHandoffs, outgoingLocalBotRequestHold } from './bot-request-open-holds'
import { QuestionReconciler } from '../../mailbox/questions/question-reconciler'
import { agentQuestionNotices } from '../../../rpc/methods/orchestration/messaging/agent-question-notices'
import { dropUnreadBotRequests } from '../../../rpc/methods/orchestration/messaging/bot-request-outcome'
import { retireChatRuns } from '../runs/retired-coordinator-runs'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { noteQuestionEdge } from '../messages/question-edges'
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

const runtime = (bots: readonly { id: string; chatSessionId?: string | null }[] = []) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: question notices read only these runtime members
  ({
    getOrchestrationDb: () => db,
    bots: { list: () => bots },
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
  running: (sessionId: string) => boolean = () => false,
  chatReceiving: (mailbox: string) => string | null = () => null
) {
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async (sessionId) => running(sessionId),
      chatReceiving,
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
  return { reconciler, quiesce }
}

it('lazily prunes downgrade-settled and orphan-only hold rows while preserving unread handoffs', () => {
  // 1) Downgrade-settled rows prune on lookup.
  db.db.exec('BEGIN IMMEDIATE')
  for (let i = 0; i < 20; i += 1) {
    const id = `msg_downgrade_${i}`
    db.db
      .prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, type, read)
         VALUES (?, ?, 'orca_session_id:chat', 'orca_session_id:child', 's', 'handoff', 1)`
      )
      .run(id, runId)
    const seq = (
      db.db.prepare('SELECT sequence FROM messages WHERE id = ?').get(id) as { sequence: number }
    ).sequence
    db.db
      .prepare(
        `INSERT INTO bot_request_open_holds (message_id, from_session, open_sequence, from_bot_id, handoff_to_bot, handoff_taken_by)
         VALUES (?, 'chat', ?, 'helper', 'child', 'session:child')`
      )
      .run(id, seq)
    db.db
      .prepare("INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')")
      .run(id)
  }
  db.db.exec('COMMIT')
  expect(db.latestOpenOutgoingLocalBotRequestSequence('chat')).toBeNull()
  expect(db.listOpenReadBotHandoffs('child', 'session:child')).toEqual([])
  expect(db.db.prepare('SELECT COUNT(*) AS count FROM bot_request_open_holds').get()).toEqual({
    count: 0
  })

  // 2) Isolated orphan-only batch (no settled rows) prunes without disturbing normal unread handoffs.
  const unreadHandoff = admit('unread handoff', {
    purpose: 'handoff',
    toBotId: 'child',
    to: 'orca_session_id:child'
  })
  db.db
    .prepare(
      `INSERT INTO bot_request_open_holds (message_id, handoff_to_bot, handoff_taken_by)
       VALUES ('msg_orphan_reset', 'child', 'session:child')`
    )
    .run()
  expect(db.listOpenReadBotHandoffs('child', 'session:child')).toEqual([])
  expect(
    db.db
      .prepare(
        "SELECT COUNT(*) AS count FROM bot_request_open_holds WHERE message_id = 'msg_orphan_reset'"
      )
      .get()
  ).toEqual({ count: 0 })
  expect(
    db.db
      .prepare('SELECT COUNT(*) AS count FROM bot_request_open_holds WHERE message_id = ?')
      .get(unreadHandoff)
  ).toEqual({ count: 1 })
})

it('holds parent questions on an unread reply only while the chat still attaches, never after deletion', async () => {
  const parent = admit('ask parent')
  db.markAsRead([parent], { kind: 'session', sessionId: 'chat' })
  const child = admit('child ask', {
    fromBotId: 'helper',
    toBotId: 'child',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    openFromSession: 'chat',
    answersRequest: parent
  })
  let alive = true
  const { reconciler, quiesce } = makeReconciler(
    () => false,
    (mailbox) => (alive && mailbox === 'orca_session_id:chat' ? 'chat' : null)
  )
  const stop = reconciler.start()
  try {
    await quiesce()
    expect(db.getBotRequestOutcome(parent)).toBeNull()

    db.recordBotAnswer(child)
    const reply = db.insertMessage({
      from: 'orca_session_id:child-chat',
      to: 'orca_session_id:chat',
      subject: 'Re: child ask',
      body: 'answer',
      threadId: child,
      payload: JSON.stringify({ requestId: child, botAnswer: { answers: 'your question' } })
    })
    // Simulate a delivered-but-unread reply so wakePending excludes it while read = 0.
    db.db.prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?").run(reply.id)
    await quiesce()
    expect(db.getBotRequestOutcome(parent)).toBeNull()

    db.markAsRead([reply.id], { kind: 'session', sessionId: 'chat' })
    await quiesce()
    expect(db.getBotRequestOutcome(parent)).toBe('unanswered')

    // Deleting a chat with a leftover unread child reply must not strand its parent question.
    const parent2 = admit('ask parent 2')
    db.markAsRead([parent2], { kind: 'session', sessionId: 'chat' })
    const child2 = admit('child ask 2', {
      fromBotId: 'helper',
      toBotId: 'child',
      from: 'orca_session_id:chat',
      to: 'orca_session_id:child-chat',
      openFromSession: 'chat',
      answersRequest: parent2
    })
    db.recordBotAnswer(child2)
    const reply2 = db.insertMessage({
      from: 'orca_session_id:child-chat',
      to: 'orca_session_id:chat',
      subject: 'Re: child ask 2',
      body: 'answer',
      threadId: child2,
      payload: JSON.stringify({ requestId: child2, botAnswer: { answers: 'your question' } })
    })
    db.db.prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?").run(reply2.id)
    alive = false
    db.clearOpenBotRequestsFromSession('chat')
    reconciler.requestForSession('chat')
    await quiesce()
    expect(db.getBotRequestOutcome(parent2)).toBe('unanswered')
  } finally {
    stop()
  }
})

it('settles a newer pendingUnheld parent when its newer child settles while an older child stays open', async () => {
  let isRunning = true
  const p1 = admit('older p1')
  db.markAsRead([p1], { kind: 'session', sessionId: 'chat' })
  admit('older c1', {
    fromBotId: 'helper',
    toBotId: 'child',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    openFromSession: 'chat',
    answersRequest: p1
  })
  const p2 = admit('newer p2')
  db.markAsRead([p2], { kind: 'session', sessionId: 'chat' })
  const { reconciler, quiesce } = makeReconciler(() => isRunning)
  const stop = reconciler.start()
  try {
    await quiesce()
    const c2 = admit('newer c2', {
      fromBotId: 'helper',
      toBotId: 'child',
      from: 'orca_session_id:chat',
      to: 'orca_session_id:child-chat',
      openFromSession: 'chat',
      answersRequest: p2
    })
    isRunning = false
    reconciler.chatObserved('chat', false)
    await quiesce()
    expect(db.getBotRequestOutcome(p2)).toBeNull()

    db.recordBotAnswer(c2)
    await quiesce()
    expect(db.getBotRequestOutcome(p2)).toBe('unanswered')
    expect(db.getBotRequestOutcome(p1)).toBeNull()
  } finally {
    stop()
  }
})

it('recovers a read delegated child handoff and releases its parent question after crash/restart', async () => {
  const chatSession = testOrcaSessionId('00000000-0000-4000-8000-00000000c4a1')
  const chatRun = db.createRun({
    objective: 'helper',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: chatSession
  }).id
  const parent = admit('parent q', { to: `orca_session_id:${chatSession}` })
  db.markAsRead([parent], { kind: 'session', sessionId: chatSession })
  const child = admit('child handoff', {
    purpose: 'handoff',
    fromBotId: 'helper',
    toBotId: 'child',
    from: `run:${chatRun}`,
    to: 'orca_session_id:child-chat',
    openFromSession: chatSession,
    answersRequest: parent
  })
  db.markAsRead([child], { kind: 'session', sessionId: 'child-chat' })

  // Fresh reconciler after crash/restart with both chats stopped.
  const { reconciler, quiesce } = makeReconciler(() => false)
  const stop = reconciler.start()
  try {
    await quiesce()
    expect(db.getBotRequestOutcome(child)).toBe('unanswered')
    expect(db.latestOpenOutgoingLocalBotRequestSequence(chatSession)).toBeNull()
    // Child notice wakes chat's Run mailbox; once read with no answer, parent settles.
    const notice = db.db
      .prepare('SELECT id FROM messages WHERE to_handle = ? AND read = 0')
      .get(`run:${chatRun}`) as { id: string } | undefined
    expect(notice?.id).toBeTruthy()
    db.markAsRead([notice!.id], { kind: 'session', sessionId: chatSession })
    await quiesce()
    expect(db.getBotRequestOutcome(parent)).toBe('unanswered')
  } finally {
    stop()
  }
})

it('drops handoffs read by X on a Run later rebound to Y without touching Y handoffs', async () => {
  const sessionX = testOrcaSessionId('00000000-0000-4000-8000-0000000000f1')
  const sessionY = testOrcaSessionId('00000000-0000-4000-8000-0000000000f2')
  const reboundRun = db.createRun({
    objective: 'rebound',
    coordinatorHandle: `orca_session_id:${sessionX}`,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: sessionX
  }).id
  const handoffReadByX = admit('read by X before rebind', {
    purpose: 'handoff',
    to: `run:${reboundRun}`
  })
  db.markAsRead([handoffReadByX], { kind: 'session', sessionId: sessionX })

  // Rebind Run from X to Y; Y reads a separate handoff on the same Run.
  db.db
    .prepare(
      `UPDATE runs
          SET coordinator_handle = ?, coordinator_orca_session_id = ?, consumer_generation = consumer_generation + 1,
              coordinator_orca_session_id_generation = consumer_generation + 1
        WHERE id = ?`
    )
    .run(`orca_session_id:${sessionY}`, sessionY, reboundRun)
  const handoffReadByY = admit('read by Y after rebind', {
    purpose: 'handoff',
    to: `run:${reboundRun}`
  })
  db.markAsRead([handoffReadByY], { kind: 'session', sessionId: sessionY })

  const retiredRuns = retireChatRuns(runtime(), sessionX)
  expect(retiredRuns).toEqual([])
  await dropUnreadBotRequests(runtime(), 'helper', 'chat-deleted', sessionX, retiredRuns)
  expect(db.getBotRequestOutcome(handoffReadByX)).toBe('dropped')
  expect(db.getBotRequestOutcome(handoffReadByY)).toBeNull()
})

it('settles interleaved parents in order as children settle newest-first', async () => {
  const p1 = admit('p1')
  db.markAsRead([p1], { kind: 'session', sessionId: 'chat' })
  const c1 = admit('c1', {
    fromBotId: 'helper',
    toBotId: 'child',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    openFromSession: 'chat',
    answersRequest: p1
  })
  const p2 = admit('p2')
  db.markAsRead([p2], { kind: 'session', sessionId: 'chat' })
  const c2 = admit('c2', {
    fromBotId: 'helper',
    toBotId: 'child',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    openFromSession: 'chat',
    answersRequest: p2
  })

  const { reconciler, quiesce } = makeReconciler()
  const stop = reconciler.start()
  try {
    await quiesce()
    expect(db.getBotRequestOutcome(p1)).toBeNull()
    expect(db.getBotRequestOutcome(p2)).toBeNull()

    db.recordBotAnswer(c2)
    await quiesce()
    expect(db.getBotRequestOutcome(p2)).toBe('unanswered')
    expect(db.getBotRequestOutcome(p1)).toBeNull()

    db.recordBotAnswer(c1)
    await quiesce()
    expect(db.getBotRequestOutcome(p1)).toBe('unanswered')
  } finally {
    stop()
  }
})

it('breaks worker-delegation cycles (A -> worker D -> B -> A) when worker D is stopped waiting', async () => {
  const sessionA = testOrcaSessionId('00000000-0000-4000-8000-00000000aa01')
  const sessionB = testOrcaSessionId('00000000-0000-4000-8000-00000000bb02')
  const sessionD = testOrcaSessionId('00000000-0000-4000-8000-00000000dd03')
  const runB = db.createRun({
    objective: 'bot B',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: sessionB
  }).id
  const task = db.createTask({ runId, spec: 'worker D' })
  const dispatchD = createRootDispatch(db, task.id, `orca_session_id:${sessionD}`)
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET creator_orca_session_id = ?, assignee_orca_session_id = ? WHERE id = ?'
    )
    .run(sessionA, sessionD, dispatchD.id)

  // D asks B a question and stops waiting; B delegates it to A via child handoff and stops; A stops.
  const qFromD = admit('D asks B', {
    purpose: 'question',
    fromBotId: 'botA',
    toBotId: 'botB',
    from: `run:${runId}`,
    to: `orca_session_id:${sessionB}`
  })
  db.markAsRead([qFromD], { kind: 'session', sessionId: sessionB })
  const hToA = admit('B delegates to A', {
    purpose: 'handoff',
    fromBotId: 'botB',
    toBotId: 'botA',
    from: `run:${runB}`,
    to: `orca_session_id:${sessionA}`,
    openFromSession: sessionB,
    answersRequest: qFromD
  })
  db.markAsRead([hToA], { kind: 'session', sessionId: sessionA })

  const { reconciler, quiesce } = makeReconciler(() => false)
  const stop = reconciler.start()
  try {
    await quiesce()
    // D is stopped (not busy), so A releases B's handoff instead of deadlocking, and B's question settles.
    expect(db.getBotRequestOutcome(hToA)).toBe('unanswered')
    expect(db.getBotRequestOutcome(qFromD)).toBe('unanswered')
  } finally {
    stop()
  }
})

it('tracks cross-bot Run rebinding by actual taker so deleting X preserves Y live handoffs and deleting Y drops them', async () => {
  const sessionX = testOrcaSessionId('00000000-0000-4000-8000-00000000c101')
  const sessionY = testOrcaSessionId('00000000-0000-4000-8000-00000000c202')
  const sharedRun = db.createRun({
    objective: 'shared run',
    coordinatorHandle: `orca_session_id:${sessionX}`,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: sessionX
  }).id
  // Admitted while Run belonged to bot X, then Run rebinds to bot Y before Y reads it.
  const handoff = admit('cross-bot run handoff', {
    purpose: 'handoff',
    toBotId: 'botX',
    to: `run:${sharedRun}`
  })
  db.markAsRead([handoff], { kind: 'session', sessionId: sessionY })

  const liveRuntime = runtime([{ id: 'botY', chatSessionId: sessionY }])
  // Deleting X's chat or whole bot X must NOT drop Y's live handoff.
  await dropUnreadBotRequests(liveRuntime, 'botX', 'chat-deleted', sessionX)
  expect(db.getBotRequestOutcome(handoff)).toBeNull()
  await dropUnreadBotRequests(liveRuntime, 'botX', 'deleted')
  expect(db.getBotRequestOutcome(handoff)).toBeNull()

  // Deleting Y's chat (or whole bot Y with extraTakerSessions) DOES drop it.
  await dropUnreadBotRequests(liveRuntime, 'botY', 'chat-deleted', sessionY)
  expect(db.getBotRequestOutcome(handoff)).toBe('dropped')
})

it('does not strand a held parent when its child settles during the initial notices await', async () => {
  const q1 = admit('held parent', { to: 'orca_session_id:chat' })
  db.markAsRead([q1], { kind: 'session', sessionId: 'chat' })
  const child = admit('child', {
    fromBotId: 'helper',
    toBotId: 'child',
    from: 'orca_session_id:chat',
    to: 'orca_session_id:child-chat',
    openFromSession: 'chat',
    answersRequest: q1
  })
  const q2 = admit('newer unheld parent', { to: 'orca_session_id:chat' })
  db.markAsRead([q2], { kind: 'session', sessionId: 'chat' })

  let releasedChild = false
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async () => false,
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    },
    notices: async (taker, ids) => {
      const writer = await agentQuestionNotices(runtime(), taker, ids)
      if (!releasedChild && ids.includes(q2)) {
        releasedChild = true
        db.recordBotAnswer(child)
      }
      return writer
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
  const stop = reconciler.start()
  try {
    await quiesce()
    expect(db.getBotRequestOutcome(q2)).toBe('unanswered')
    expect(db.getBotRequestOutcome(q1)).toBe('unanswered')
  } finally {
    stop()
  }
})

it('holds parent handoffs for running grandchild helpers, /clear successor workers, and workers admitted during notices await', async () => {
  const rootA = testOrcaSessionId('00000000-0000-4000-8000-00000000d101')
  const liveA = testOrcaSessionId('00000000-0000-4000-8000-00000000d102')
  const workerD = testOrcaSessionId('00000000-0000-4000-8000-00000000d201')
  const workerE = testOrcaSessionId('00000000-0000-4000-8000-00000000d301')
  const handoff = admit('handoff to A', {
    purpose: 'handoff',
    fromBotId: 'asker',
    toBotId: 'botA',
    from: `run:${runId}`,
    to: `orca_session_id:${liveA}`,
    openFromSession: 'upstream'
  })
  // Stamp taken_by as lineage root (as stampQuestionTakes does after /clear).
  db.markAsRead([handoff], { kind: 'session', sessionId: rootA })

  let eRunning = true
  let admittedWorker = false
  let dispatchEId = ''
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => (root === rootA ? liveA : root),
      chatRunning: async (id) => id === workerE && eRunning,
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    },
    notices: async (taker, ids) => {
      const writer = await agentQuestionNotices(runtime(), taker, ids)
      if (!admittedWorker) {
        admittedWorker = true
        // Admitted during notices await on the /clear successor liveA, with stopped D delegating to running grandchild E.
        const taskD = db.createTask({ runId, spec: 'worker D' })
        const dispatchD = createRootDispatch(db, taskD.id, `orca_session_id:${workerD}`)
        db.db
          .prepare(
            'UPDATE dispatch_contexts SET creator_orca_session_id = ?, assignee_orca_session_id = ? WHERE id = ?'
          )
          .run(liveA, workerD, dispatchD.id)
        const taskE = db.createTask({ runId, spec: 'worker E' })
        const dispatchE = createRootDispatch(db, taskE.id, `orca_session_id:${workerE}`)
        db.db
          .prepare(
            'UPDATE dispatch_contexts SET creator_dispatch_id = ?, assignee_orca_session_id = ? WHERE id = ?'
          )
          .run(dispatchD.id, workerE, dispatchE.id)
        dispatchEId = dispatchE.id
        noteQuestionEdge({ kind: 'dispatch', id: dispatchD.id })
        noteQuestionEdge({ kind: 'dispatch', id: dispatchE.id })
      }
      return writer
    },
    sessionParty: (sessionId) => `session:${sessionId === liveA ? rootA : sessionId}`,
    terminalParty: () => null
  })
  const quiesce = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }
  const stop = reconciler.start()
  try {
    await quiesce()
    // Held while grandchild E runs (despite A and D being stopped, A being /clear successor, and D admitted mid-notices).
    expect(db.getBotRequestOutcome(handoff)).toBeNull()
    // Once grandchild E stops, parent handoff settles cleanly.
    eRunning = false
    reconciler.chatObserved(workerE, false)
    noteQuestionEdge({ kind: 'dispatch', id: dispatchEId })
    await quiesce()
    expect(db.getBotRequestOutcome(handoff)).toBe('unanswered')
  } finally {
    stop()
  }
})

it('matches unread child replies on /clear successor mailboxes and preserves canonicalized home-bot rebound handoffs', () => {
  const root = testOrcaSessionId('00000000-0000-4000-8000-00000000e101')
  const live = testOrcaSessionId('00000000-0000-4000-8000-00000000e102')
  const parent = admit('parent on root', { to: `orca_session_id:${root}` })
  const child = admit('child from live successor', {
    fromBotId: 'helper',
    toBotId: 'child',
    from: `orca_session_id:${live}`,
    to: 'orca_session_id:child-chat',
    openFromSession: root,
    answersRequest: parent
  })
  db.recordBotAnswer(child)
  db.insertMessage({
    from: 'orca_session_id:child-chat',
    to: `orca_session_id:${live}`,
    subject: 'Re: child from live successor',
    body: 'done',
    threadId: child,
    payload: JSON.stringify({ requestId: child, botAnswer: { answers: 'your question' } })
  })
  const parentSeq = db.getMessageById(parent)!.sequence
  const hold = outgoingLocalBotRequestHold(db, root, parentSeq, parentSeq, [
    `orca_session_id:${live}`
  ])
  expect(hold.unreadHeld).toBe(true)
  expect(hold.holdSeq).toBeGreaterThan(parentSeq)

  // Rebound handoff taken by live session is protected when whole-bot delete falls back to homeBotBySession.
  const handoff = admit('rebound', { purpose: 'handoff', toBotId: 'botX', to: `run:${runId}` })
  db.markAsRead([handoff], { kind: 'session', sessionId: live })
  expect(
    abandonedReadBotHandoffs(
      db,
      'botX',
      'deleted',
      undefined,
      undefined,
      [{ id: 'botY', chatSessionId: live }],
      () => null
    )
  ).toHaveLength(0)
})
