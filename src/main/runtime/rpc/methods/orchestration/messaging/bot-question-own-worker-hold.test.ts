import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchCreator } from '../../../../orchestration/db/dispatch-depth'
import { rebindRestartedWorkerTerminal } from '../../../../orchestration/db/worker-dispatch/worker-restart-resume'
import { QuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler'
import type { QuestionNotice } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'

const ASKER = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const TAKER = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const SUCCESSOR = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
const OTHER = testOrcaSessionId('44444444-4444-4444-8444-444444444444')
const WORKER = 'term_review_worker'
const HELPER = 'term_review_helper'
const RESUMED = 'term_review_resumed'
const UNRELATED = 'term_unrelated_worker'
const TERMINALS = [WORKER, HELPER, RESUMED, UNRELATED]
// The bound on a worker Orca can't observe yet, written out so a changed bound fails here.
const BOUND_MS = 10 * 60 * 1000

const chat = (orcaSessionId: string): DispatchCreator => ({
  kind: 'session',
  orcaSessionId: testOrcaSessionId(orcaSessionId)
})
const terminal = (handle: string): DispatchCreator => ({
  kind: 'terminal',
  handle,
  paneKey: `pane_${handle}`,
  processIncarnation: `inc_${handle}`
})

// Bot B takes bot A's question, starts a review worker without `--for`, and ends its turn.
describe("a bot question whose taker's own worker is still running", () => {
  let db: OrchestrationDb
  let working: Set<string>
  let live: string
  let told: QuestionNotice[]
  // Runs while a decision awaits its notice wording, or its taker's chat status.
  let duringNotices: (() => Promise<void> | void) | null
  let duringChatRead: (() => void) | null

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    working = new Set(TERMINALS)
    live = TAKER
    told = []
    duringNotices = null
    duringChatRead = null
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    db.close()
  })

  function reconciler(): QuestionReconciler {
    return new QuestionReconciler(db, {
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
          TERMINALS.includes(handle)
            ? {
                ptyId: `pty_${handle}`,
                paneKeys: [],
                asking: false,
                takesInput: false,
                working: working.has(handle)
              }
            : null,
        terminalHandingOver: () => false
      },
      notices: async () => {
        const during = duringNotices
        duringNotices = null
        await during?.()
        return (notice) => {
          told.push(notice)
          return 'told'
        }
      },
      // A /clear successor takes mail as its lineage root, as in production.
      sessionParty: (session) => `session:${session === SUCCESSOR ? TAKER : session}`,
      terminalParty: () => null
    })
  }

  function start(): QuestionReconciler {
    const started = reconciler()
    onTestFinished(started.start())
    return started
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
    db.markAsRead([question.id], { kind: 'session', sessionId: TAKER })
    return question.id
  }

  /** A worker start accepted from `creator`, with no terminal yet. */
  function startWorker(creator: DispatchCreator): string {
    const run = db.createRun({
      objective: 'review',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: OTHER
    })
    const task = db.createTask({ spec: 'review', runId: run.id })
    return db.createStartingWorkerDispatch({
      creator,
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    }).dispatch.id
  }

  /** Its terminal is bound; the start itself hasn't settled. */
  function attach(dispatchId: string, handle: string): void {
    db.prepareStartingWorkerAuthority({
      dispatchId,
      handle,
      paneKey: `pane_${handle}`,
      processIncarnation: `inc_${handle}`,
      worktreeId: 'wt_review',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
  }

  function launch(creator: DispatchCreator, handle = WORKER): string {
    const dispatchId = startWorker(creator)
    attach(dispatchId, handle)
    db.markWorkerDispatchReady(dispatchId)
    return dispatchId
  }

  function awaiting(id: string): unknown {
    return db.db.prepare('SELECT awaiting FROM bot_requests WHERE message_id = ?').get(id)?.awaiting
  }

  it('holds the notice until that worker settles, then tells the asker once', async () => {
    const reconciler = start()
    const dispatchId = launch(chat(TAKER))
    const id = askTaker()
    await settle(reconciler)

    expect(told).toEqual([])
    expect(awaiting(id)).toBe(1)

    working.delete(WORKER)
    db.completeDispatch(dispatchId)
    await settle(reconciler)

    expect(told).toEqual([{ messageId: id, taker: `session:${TAKER}`, kind: 'bot' }])
    expect(awaiting(id)).toBeNull()
  })

  it('tells the asker once that worker rests without reporting, so it is never held silently', async () => {
    const reconciler = start()
    launch(chat(TAKER))
    const id = askTaker()
    await settle(reconciler)
    expect(told).toEqual([])

    working.delete(WORKER)
    reconciler.terminalChanged(`terminal:${WORKER}`, false)
    await settle(reconciler)

    expect(told).toHaveLength(1)
    expect(awaiting(id)).toBeNull()
  })

  it("holds for a worker the taker's /clear successor started", async () => {
    live = SUCCESSOR
    const reconciler = start()
    const dispatchId = launch(chat(SUCCESSOR))
    askTaker()
    await settle(reconciler)
    expect(told).toEqual([])

    working.delete(WORKER)
    db.completeDispatch(dispatchId)
    await settle(reconciler)
    expect(told).toHaveLength(1)
  })

  it('holds for its own worker while one another chat started cannot delay the notice', async () => {
    const reconciler = start()
    const own = launch(chat(TAKER))
    launch(chat(OTHER), UNRELATED)
    const id = askTaker()
    await settle(reconciler)
    expect(told).toEqual([])

    working.delete(WORKER)
    db.completeDispatch(own)
    await settle(reconciler)

    expect(told).toHaveLength(1)
    expect(awaiting(id)).toBeNull()
  })

  it("holds for a helper still working under the taker's settled worker", async () => {
    const reconciler = start()
    const own = launch(chat(TAKER))
    const helper = launch(terminal(WORKER), HELPER)
    working.delete(WORKER)
    db.completeDispatch(own)
    askTaker()
    await settle(reconciler)
    expect(told).toEqual([])

    working.delete(HELPER)
    db.completeDispatch(helper)
    await settle(reconciler)
    expect(told).toHaveLength(1)
  })

  it('holds for a worker the taker starts while the notice wording is read', async () => {
    const reconciler = start()
    duringNotices = () => void launch(chat(TAKER))
    const id = askTaker()
    await settle(reconciler)

    expect(told).toEqual([])
    expect(awaiting(id)).toBe(1)
  })

  it("holds for a worker the taker starts while its chat's status is read", async () => {
    const reconciler = start()
    duringChatRead = () => void launch(chat(TAKER))
    const id = askTaker()
    await settle(reconciler)

    expect(told).toEqual([])
    expect(awaiting(id)).toBe(1)
  })

  it('tells the asker once a start Orca never saw attach reaches its bound', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const reconciler = start()
    db.markWorkerStartUnknown(startWorker(chat(TAKER)), 'accepted', 'no terminal')
    const id = askTaker()
    await settle(reconciler)
    expect(told).toEqual([])

    // Still held 9.5 minutes in, decided again then, so a shorter bound fails here.
    vi.advanceTimersByTime(570_000)
    reconciler.decideAll()
    await settle(reconciler)
    expect(told).toEqual([])
    expect(awaiting(id)).toBe(1)

    vi.advanceTimersByTime(31_000)
    await settle(reconciler)
    expect(told).toHaveLength(1)
    expect(awaiting(id)).toBeNull()
  })

  it('keeps holding past the bound for a still-starting worker its terminal shows working', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const reconciler = start()
    attach(startWorker(chat(TAKER)), WORKER)
    const id = askTaker()
    await settle(reconciler)
    expect(told).toEqual([])

    vi.advanceTimersByTime(BOUND_MS + 1000)
    reconciler.terminalChanged(`terminal:${WORKER}`, false)
    await settle(reconciler)
    expect(told).toEqual([])
    expect(awaiting(id)).toBe(1)
  })

  it('decides again when the bound passes between reading the clock and arming its timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const reconciler = start()
    db.markWorkerStartUnknown(startWorker(chat(TAKER)), 'accepted', 'no terminal')
    const early = Date.now()
    // From the taker's chat read on, the clock steps past the bound after its first read.
    const reads = vi.spyOn(Date, 'now')
    duringChatRead = () => {
      let first = true
      reads.mockImplementation(() => {
        const at = first ? early : early + BOUND_MS + 60_000
        first = false
        return at
      })
    }
    const id = askTaker()
    await settle(reconciler)
    expect(told).toEqual([])

    await vi.runAllTimersAsync()
    await settle(reconciler)
    expect(told).toHaveLength(1)
    expect(awaiting(id)).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  /** Starts a reconciler whose first decision pauses at its notice wording until resumed. */
  async function pausedThenStopped(): Promise<QuestionReconciler> {
    const paused = reconciler()
    const stop = paused.start()
    let resume!: () => void
    duringNotices = () => new Promise<void>((resolve) => (resume = resolve))
    askTaker()
    await new Promise((resolve) => setImmediate(resolve))
    stop()
    resume()
    await settle(paused)
    return paused
  }

  it('writes no notice once stopped mid-decision, and a new reconciler tells it', async () => {
    const paused = await pausedThenStopped()
    paused.decideAll()
    await settle(paused)
    expect(told).toEqual([])

    await settle(start())
    expect(told).toHaveLength(1)
  })

  it('arms no timer once stopped mid-decision, and a new reconciler arms it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    db.markWorkerStartUnknown(startWorker(chat(TAKER)), 'accepted', 'no terminal')
    await pausedThenStopped()
    expect(vi.getTimerCount()).toBe(0)

    const replacement = start()
    await settle(replacement)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(BOUND_MS + 1000)
    await settle(replacement)
    expect(told).toHaveLength(1)
  })

  it("decides again when a lost worker's terminal is rebound to its resumed one", async () => {
    const reconciler = start()
    const dispatchId = launch(chat(TAKER))
    const id = askTaker()
    await settle(reconciler)
    expect(told).toEqual([])

    // The resumed agent waits for input; the lost terminal never reports again.
    working.delete(RESUMED)
    expect(
      rebindRestartedWorkerTerminal(db, {
        dispatchId,
        handle: RESUMED,
        paneKey: `pane_${RESUMED}`,
        processIncarnation: `inc_${RESUMED}_2`
      })
    ).toBe(true)
    await settle(reconciler)

    expect(told).toHaveLength(1)
    expect(awaiting(id)).toBeNull()
  })
})
