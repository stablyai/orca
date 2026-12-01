import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { noteQuestionEdge } from '../../../../orchestration/db/messages/question-edges'
import { QuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler'
import {
  UNOBSERVED_WORKER_HOLD_MS,
  type QuestionNotice
} from '../../../../orchestration/mailbox/questions/question-reconcile'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'

const ASKER = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const TAKER = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const SUCCESSOR = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
const OTHER = testOrcaSessionId('44444444-4444-4444-8444-444444444444')
const WORKER_CHAT = testOrcaSessionId('55555555-5555-4555-8555-555555555555')
const WORKER = 'term_review_worker'
const HELPER = 'term_review_helper'
const UNRELATED = 'term_unrelated_worker'

// Bot B takes bot A's question, starts a review worker without `--for`, and ends its turn.
describe("a bot question whose taker's own worker is still running", () => {
  let db: OrchestrationDb
  let workerWorking: boolean
  let working: Set<string>
  let live: string
  let told: QuestionNotice[]
  // Runs while a decision awaits its notice wording, or its taker's chat status.
  let duringNotices: (() => void) | null
  let duringChatRead: (() => void) | null

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    workerWorking = true
    working = new Set([HELPER, UNRELATED])
    live = TAKER
    told = []
    duringNotices = null
    duringChatRead = null
  })
  afterEach(() => {
    vi.useRealTimers()
    db.close()
  })

  function start(): QuestionReconciler {
    const reconciler = new QuestionReconciler(db, {
      reads: {
        liveSession: (root) => (root === TAKER ? live : root),
        chatRunning: async () => {
          const during = duringChatRead
          duringChatRead = null
          during?.()
          return false
        },
        chatReceiving: () => null,
        chatHandingOver: () => false,
        terminal: (handle) =>
          [WORKER, HELPER, UNRELATED].includes(handle)
            ? {
                ptyId: `pty_${handle}`,
                paneKeys: [],
                asking: false,
                takesInput: false,
                working: handle === WORKER ? workerWorking : working.has(handle)
              }
            : null,
        terminalHandingOver: () => false
      },
      notices: async () => {
        const during = duringNotices
        duringNotices = null
        during?.()
        return (notice) => {
          told.push(notice)
          return 'told'
        }
      },
      // A /clear successor takes mail as its lineage root, as in production.
      sessionParty: (session) => `session:${session === SUCCESSOR ? TAKER : session}`,
      terminalParty: () => null
    })
    onTestFinished(reconciler.start())
    return reconciler
  }

  async function settle(reconciler: QuestionReconciler): Promise<void> {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
    }
  }

  function askTaker(): string {
    const question = db.insertMessage({
      from: `orca_session_id:${ASKER}`,
      to: `orca_session_id:${TAKER}`,
      subject: 'Review this branch',
      type: 'question'
    })
    db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, ?, 'bot_a', 'bot_b', 'question', 1, '{}')`
      )
      .run(question.id, question.id)
    return question.id
  }

  function startWorker(
    creator: string,
    worker: { handle?: string | null; parent?: string } = {}
  ): string {
    const run = db.createRun({
      objective: 'review',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId(creator)
    })
    const task = db.createTask({ spec: 'review', runId: run.id })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: worker.handle ?? WORKER,
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    db.db
      .prepare(
        `UPDATE dispatch_contexts SET creator_orca_session_id = ?, creator_dispatch_id = ?,
           assignee_handle = ?, status = 'dispatched' WHERE id = ?`
      )
      .run(
        creator,
        worker.parent ?? null,
        worker.handle === undefined ? WORKER : worker.handle,
        dispatch.id
      )
    return dispatch.id
  }

  function settleDispatch(dispatchId: string): void {
    db.db.prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`).run(dispatchId)
    noteQuestionEdge({ kind: 'dispatch', id: dispatchId })
  }

  function awaiting(id: string): unknown {
    return db.db.prepare('SELECT awaiting FROM bot_requests WHERE message_id = ?').get(id)?.awaiting
  }

  it('holds the notice until that worker settles, then tells the asker once', async () => {
    const reconciler = start()
    const id = askTaker()
    const dispatchId = startWorker(TAKER)
    db.markAsRead([id], { kind: 'session', sessionId: TAKER })
    await settle(reconciler)

    expect(told).toEqual([])
    expect(awaiting(id)).toBe(1)

    workerWorking = false
    db.db.prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`).run(dispatchId)
    noteQuestionEdge({ kind: 'dispatch', id: dispatchId })
    await settle(reconciler)

    expect(told).toEqual([{ messageId: id, taker: `session:${TAKER}`, kind: 'bot' }])
    expect(awaiting(id)).toBeNull()
  })

  it('tells the asker once that worker rests without reporting, so it is never held silently', async () => {
    const reconciler = start()
    const id = askTaker()
    startWorker(TAKER)
    db.markAsRead([id], { kind: 'session', sessionId: TAKER })
    await settle(reconciler)
    expect(told).toEqual([])

    workerWorking = false
    reconciler.terminalChanged(`terminal:${WORKER}`, false)
    await settle(reconciler)

    expect(told).toHaveLength(1)
    expect(awaiting(id)).toBeNull()
  })

  it("holds for a worker the taker's /clear successor started", async () => {
    live = SUCCESSOR
    const reconciler = start()
    const id = askTaker()
    const dispatchId = startWorker(SUCCESSOR)
    db.markAsRead([id], { kind: 'session', sessionId: TAKER })
    await settle(reconciler)
    expect(told).toEqual([])

    workerWorking = false
    db.db.prepare(`UPDATE dispatch_contexts SET status = 'failed' WHERE id = ?`).run(dispatchId)
    noteQuestionEdge({ kind: 'dispatch', id: dispatchId })
    await settle(reconciler)
    expect(told).toHaveLength(1)
  })

  it('holds for its own worker while one another chat started cannot delay the notice', async () => {
    const reconciler = start()
    const id = askTaker()
    const own = startWorker(TAKER)
    startWorker(OTHER, { handle: UNRELATED })
    db.markAsRead([id], { kind: 'session', sessionId: TAKER })
    await settle(reconciler)
    expect(told).toEqual([])

    workerWorking = false
    settleDispatch(own)
    await settle(reconciler)

    expect(told).toHaveLength(1)
    expect(awaiting(id)).toBeNull()
  })

  it("holds for a helper still working under the taker's settled worker", async () => {
    const reconciler = start()
    const id = askTaker()
    const own = startWorker(TAKER)
    const helper = startWorker(WORKER_CHAT, { handle: HELPER, parent: own })
    workerWorking = false
    db.db.prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`).run(own)
    db.markAsRead([id], { kind: 'session', sessionId: TAKER })
    await settle(reconciler)
    expect(told).toEqual([])

    working.delete(HELPER)
    settleDispatch(helper)
    await settle(reconciler)
    expect(told).toHaveLength(1)
  })

  it('holds for a worker the taker starts while the notice wording is read', async () => {
    const reconciler = start()
    const id = askTaker()
    duringNotices = () => startWorker(TAKER)
    db.markAsRead([id], { kind: 'session', sessionId: TAKER })
    await settle(reconciler)

    expect(told).toEqual([])
    expect(awaiting(id)).toBe(1)
  })

  it("holds for a worker the taker starts while its chat's status is read", async () => {
    const reconciler = start()
    const id = askTaker()
    duringChatRead = () => startWorker(TAKER)
    db.markAsRead([id], { kind: 'session', sessionId: TAKER })
    await settle(reconciler)

    expect(told).toEqual([])
    expect(awaiting(id)).toBe(1)
  })

  it('tells the asker once a start Orca never saw attach reaches its bound', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const reconciler = start()
    const id = askTaker()
    const dispatchId = startWorker(TAKER, { handle: null })
    db.db
      .prepare(`INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'start_unknown')`)
      .run(dispatchId)
    db.markAsRead([id], { kind: 'session', sessionId: TAKER })
    await settle(reconciler)
    expect(told).toEqual([])

    vi.advanceTimersByTime(UNOBSERVED_WORKER_HOLD_MS + 1000)
    await settle(reconciler)
    expect(told).toHaveLength(1)
    expect(awaiting(id)).toBeNull()
  })
})
