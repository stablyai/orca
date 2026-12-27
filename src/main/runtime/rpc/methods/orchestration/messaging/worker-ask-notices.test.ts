import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import {
  retireCoordinatorChatRuns,
  retireCoordinatorPaneRuns
} from '../../../../orchestration/db/runs/retired-coordinator-runs'
import { handOverCoordinatorChatRuns } from '../../../../orchestration/db/runs/run-coordinator-handover'
import { startRestingQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { caller, DOCS_CHAT, RANGER_CHAT, WORKER } from './bot-recipient.test-fixture'
import { workerAskNotices } from './worker-ask-notices'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function setupCoordinator() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const harness = createOrchestrationRpcHarness()
  const { db, runtime } = harness.setup(false)
  const coordinator = caller(DOCS_CHAT)
  const chat = { runtime, orchestrationCaller: coordinator }
  const run = db.runs.createRun({
    objective: 'Review',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: coordinator.orcaSessionId
  })
  let running = true
  let awaitingPerson = false
  const { reconciler, stop } = startRestingQuestionReconciler(
    db,
    async (taker) => workerAskNotices(runtime, taker),
    { chatRunning: async () => running, chatAwaitsPerson: async () => awaitingPerson }
  )
  onTestFinished(() => {
    stop()
    harness.cleanup()
  })

  const from = coordinator.address
  const reply = (id: string, body = 'Yes') =>
    harness.call('orchestration.reply', { from, id, body }, chat)
  const send = (dispatchId: string, type: 'handoff' | 'status' | 'question', threadId?: string) =>
    harness.call(
      'orchestration.send',
      { from, to: `dispatch:${dispatchId}`, type, threadId, subject: 'Waiting on owner' },
      chat
    )
  async function take(id: string) {
    running = true
    awaitingPerson = false
    db.inbox.markAsRead([id], { kind: 'session', sessionId: DOCS_CHAT })
    await Promise.resolve()
    await reconciler.settled()
  }
  async function endTurn(asking = false) {
    running = false
    awaitingPerson = asking
    reconciler.chatObserved(DOCS_CHAT, false)
    await reconciler.settled()
  }
  return { db, runtime, run, harness, reconciler, send, take, endTurn, reply }
}

type Hold = 'threaded' | 'unthreaded' | 'question' | 'none'

function setup() {
  const { db, runtime, run, harness, reconciler, send, take, endTurn, reply } = setupCoordinator()
  const worker = caller(WORKER)
  const task = db.tasks.createTask({ spec: 'Ship', runId: run.id })
  const dispatch = createRootDispatch(db, task.id, worker.address)
  async function ask(hold: Hold, wait = true, asking = false) {
    const answer = harness.call(
      'orchestration.ask',
      { from: worker.address, question: 'Ship?', wait, timeoutMs: 1000 },
      { runtime, orchestrationCaller: worker }
    )
    const id = db.runDeliveries.getUnreadRunMailbox(run.id)[0]!.id
    await take(id)
    if (hold !== 'none') {
      const type = hold === 'question' ? 'question' : 'handoff'
      await send(dispatch.id, type, hold === 'unthreaded' ? undefined : id)
    }
    await endTurn(asking)
    return { id, answer }
  }
  return { db, run, reconciler, ask, reply, endTurn }
}

it('keeps ask --wait open for a threaded hold until the reply, but not for the next ask', async () => {
  const { ask, reply } = setup()
  const first = await ask('threaded')
  await reply(first.id)
  await expect(first.answer).resolves.toMatchObject({ answer: 'Yes', timedOut: false })

  const next = await ask('none')
  await expect(next.answer).resolves.toMatchObject({ told: 'unanswered', timedOut: false })
})

it('keeps a worker question open after a blank reply and delivers the first real answer intact', async () => {
  const { ask, reply, db } = setup()
  const { id, answer } = await ask('threaded')
  await expect(reply(id, ' \t\n')).rejects.toThrow('Missing --body')
  expect(db.questions.getQuestion(id)).toMatchObject({ status: 'pending', answer_message_id: null })
  await reply(id, '  Yes  ')
  await expect(answer).resolves.toMatchObject({ answer: '  Yes  ', timedOut: false })
})

it('releases a held wait when the coordinator is retired', async () => {
  const { db, reconciler, ask } = setup()
  const held = await ask('threaded')
  expect(db.questions.getQuestion(held.id)?.told).toBeNull()
  retireCoordinatorChatRuns(db, DOCS_CHAT)
  await Promise.resolve()
  await reconciler.settled()
  await expect(held.answer).resolves.toMatchObject({ told: 'unanswered', timedOut: false })
})

const NEXT_CHAT = caller(RANGER_CHAT).orcaSessionId

it.each([
  [
    'handed over to another chat',
    (db: OrchestrationDb) =>
      handOverCoordinatorChatRuns(db, caller(DOCS_CHAT).orcaSessionId, NEXT_CHAT)
  ],
  [
    'rebound by run-use',
    (db: OrchestrationDb, runId: string) =>
      db.runBindings.bindRun({
        runId,
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: NEXT_CHAT
      })
  ]
])('releases a held wait when its Run is %s', async (_, rebind) => {
  const { db, run, reconciler, ask } = setup()
  const held = await ask('threaded')
  expect(db.questions.getQuestion(held.id)?.told).toBeNull()
  rebind(db, run.id)
  await Promise.resolve()
  await reconciler.settled()
  await expect(held.answer).resolves.toMatchObject({ told: 'unanswered', timedOut: false })
})

it('holds a worker ask while a chat coordinator awaits a person, and releases it when the prompt ends or the Run retires', async () => {
  const { db, reconciler, ask, endTurn } = setup()
  const first = await ask('none', true, true)
  expect(db.questions.getQuestion(first.id)?.told).toBeNull()

  await endTurn(false)
  await expect(first.answer).resolves.toMatchObject({ told: 'unanswered', timedOut: false })

  const second = await ask('none', true, true)
  expect(db.questions.getQuestion(second.id)?.told).toBeNull()
  retireCoordinatorChatRuns(db, DOCS_CHAT)
  await Promise.resolve()
  await reconciler.settled()
  await expect(second.answer).resolves.toMatchObject({ told: 'unanswered', timedOut: false })
})

it('holds a worker ask while a terminal coordinator awaits a person, and releases it when asking clears, the PTY disconnects, or the Run retires', async () => {
  const harness = createOrchestrationRpcHarness()
  const { db, runtime } = harness.setup(false)
  const paneKey = 'tab-coord:leaf-coord'
  const handle = 'term_coord'
  const ptyId = 'pty_coord'
  const run = db.runs.createRun({
    objective: 'Review',
    coordinatorHandle: handle,
    coordinatorPaneKey: paneKey,
    coordinatorOrcaSessionId: null
  })
  let state: {
    ptyId: string
    paneKeys: readonly string[]
    asking: boolean
    takesInput: boolean
    working: boolean
  } | null = { ptyId, paneKeys: [paneKey], asking: false, takesInput: true, working: true }
  const { reconciler, stop } = startRestingQuestionReconciler(
    db,
    async (taker) => workerAskNotices(runtime, taker),
    { terminal: (h) => (h === handle ? state : null) }
  )
  onTestFinished(() => {
    stop()
    harness.cleanup()
  })

  const worker = caller(WORKER)
  const task = db.tasks.createTask({ spec: 'Ship', runId: run.id })
  createRootDispatch(db, task.id, worker.address)

  async function askAndPauseOnPrompt() {
    state = { ptyId, paneKeys: [paneKey], asking: false, takesInput: true, working: true }
    const answer = harness.call(
      'orchestration.ask',
      { from: worker.address, question: 'Proceed?', wait: true, timeoutMs: 1000 },
      { runtime, orchestrationCaller: worker }
    )
    const id = db.runDeliveries.getUnreadRunMailbox(run.id)[0]!.id
    db.inbox.markAsRead([id], { kind: 'terminal', handle })
    await Promise.resolve()
    await reconciler.settled()
    state = { ptyId, paneKeys: [paneKey], asking: true, takesInput: true, working: false }
    reconciler.terminalChanged(`terminal:${handle}`, false)
    await reconciler.settled()
    return { id, answer }
  }

  const first = await askAndPauseOnPrompt()
  expect(db.questions.getQuestion(first.id)?.told).toBeNull()
  state = { ptyId, paneKeys: [paneKey], asking: false, takesInput: true, working: false }
  reconciler.terminalChanged(`terminal:${handle}`, false)
  await reconciler.settled()
  await expect(first.answer).resolves.toMatchObject({ told: 'unanswered', timedOut: false })

  const second = await askAndPauseOnPrompt()
  expect(db.questions.getQuestion(second.id)?.told).toBeNull()
  state = null
  reconciler.ptyChanged(ptyId)
  await reconciler.settled()
  await expect(second.answer).resolves.toMatchObject({ told: 'unanswered', timedOut: false })

  const third = await askAndPauseOnPrompt()
  expect(db.questions.getQuestion(third.id)?.told).toBeNull()
  retireCoordinatorPaneRuns(db, paneKey)
  await Promise.resolve()
  await reconciler.settled()
  await expect(third.answer).resolves.toMatchObject({ told: 'unanswered', timedOut: false })
})
