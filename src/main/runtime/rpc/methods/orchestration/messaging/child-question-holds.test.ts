import { expect, it, onTestFinished } from 'vitest'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import type { QuestionPartyReads } from '../../../../orchestration/mailbox/questions/question-party-facts'
import { startRestingQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { workerAskNotices } from './worker-ask-notices'

const PARENT = 'term_parent'
const COORDINATOR = 'term_coord'

/** A child's question its parent worker took, held, and passed up to the Run's coordinator. */
async function holdChildQuestion() {
  const harness = createOrchestrationRpcHarness()
  const { db, runtime, activeRunId: runId = '' } = harness.setup()
  const working = new Set([PARENT, COORDINATOR])
  const terminal: QuestionPartyReads['terminal'] = (handle) => ({
    ptyId: `pty_${handle}`,
    paneKeys: [],
    asking: false,
    awaitsPerson: false,
    takesInput: false,
    working: working.has(handle),
    succeeded: false
  })
  const listen = () =>
    startRestingQuestionReconciler(db, async (taker) => workerAskNotices(runtime, taker), {
      terminal
    })
  let listening = listen()
  onTestFinished(() => {
    listening.stop()
    harness.cleanup()
  })
  async function settle() {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await listening.reconciler.settled()
    }
  }
  async function endTurn(handle: string) {
    working.delete(handle)
    listening.reconciler.terminalChanged(`terminal:${handle}`, false)
    await settle()
  }
  async function restart() {
    listening.stop()
    listening = listen()
    await settle()
  }
  const parent = createRootDispatch(db, db.tasks.createTask({ spec: 'Lead', runId }).id, PARENT)
  const child = db.dispatches.createDispatchContext({
    taskId: db.tasks.createTask({ spec: 'Help', runId }).id,
    assigneeHandle: 'term_child',
    creator: { kind: 'terminal', handle: PARENT },
    maxDepth: 3
  })
  function ask(dispatchId: string, askerHandle: string, to: string, reader: string) {
    const { message } = db.questions.createQuestion({
      runId,
      dispatchId,
      askerHandle,
      question: 'Ship?',
      to
    })
    db.inbox.markAsRead([message.id], { kind: 'terminal', handle: reader })
    return message.id
  }
  const hold = (from: string, to: string, threadId: string) =>
    db.messages.insertMessage({
      from,
      to: `dispatch:${to}`,
      threadId,
      subject: 'Asking the user',
      type: 'handoff'
    })
  const asked = ask(child.id, 'term_child', `dispatch:${parent.id}`, PARENT)
  hold(PARENT, child.id, asked)
  const upstream = ask(parent.id, PARENT, `run:${runId}`, COORDINATOR)
  hold(COORDINATOR, parent.id, upstream)
  await endTurn(COORDINATOR)
  const told = () => db.questions.getQuestion(asked)?.told
  return { db, runId, parent, child, asked, upstream, told, ask, hold, settle, endTurn, restart }
}

type Held = Awaited<ReturnType<typeof holdChildQuestion>>

const answer = (db: OrchestrationDb, runId: string, messageId: string) =>
  db.questions.answerQuestion({
    messageId,
    runId,
    body: 'Yes',
    consumerGeneration: db.runs.getRun(runId)!.consumer_generation
  })

const ENDS: [string, (held: Held) => unknown][] = [
  ['reports done', ({ db, parent }) => db.dispatchCompletion.completeDispatch(parent.id)],
  ['fails', ({ db, parent }) => db.dispatchCompletion.failDispatch(parent.id, 'worker exited')],
  ['is stopped', ({ db, parent }) => db.workerStops.beginWorkerStop(parent.id, 'epoch')],
  [
    'reads its answer and rests',
    ({ db, runId, upstream }) =>
      db.inbox.markAsRead([answer(db, runId, upstream).message.id], { kind: 'orca' })
  ],
  [
    'loses its coordinator, reads that and rests',
    async ({ db, runId, parent, settle }) => {
      db.runBindings.bindRun({
        runId,
        coordinatorHandle: 'term_next',
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: null
      })
      await settle()
      const unread = db.inbox.getUnreadMessages(`dispatch:${parent.id}`).map(({ id }) => id)
      db.inbox.markAsRead(unread, { kind: 'orca' })
    }
  ]
]

it.each(ENDS)(
  'keeps a held child waiting, also after a restart, until its parent %s',
  async (_, end) => {
    const held = await holdChildQuestion()
    await held.endTurn(PARENT)
    await held.restart()
    expect(held.told()).toBeNull()
    expect(held.db.questions.awaitsAnswerToLatestQuestion(held.child.id)).toBe(true)

    await end(held)
    await held.settle()
    await held.endTurn(PARENT)
    expect(held.told()).toBe('unanswered')
    const notices = held.db.inbox
      .getAllMessages(`dispatch:${held.child.id}`)
      .filter(({ subject }) => subject === 'Re: Question')
    expect(notices).toHaveLength(1)
  }
)

it("does not hold a child's question on one its parent had already passed up", async () => {
  const { db, parent, child, told, ask, hold, endTurn } = await holdChildQuestion()
  const later = ask(child.id, 'term_child', `dispatch:${parent.id}`, PARENT)
  hold(PARENT, child.id, later)
  await endTurn(PARENT)
  expect(db.questions.getQuestion(later)?.told).toBe('unanswered')
  expect(told()).toBeNull()
})

it.each([
  { sent: 'before', createdAt: '2020-01-01 00:00:00', told: 'unanswered' },
  { sent: 'after', createdAt: '2099-01-01 00:00:00', told: null }
])(
  "counts a coordinator's hold on a handed-back question it read only when sent $sent hand-back",
  async ({ createdAt, told }) => {
    const held = await holdChildQuestion()
    const { db, parent, child, asked } = held
    db.db
      .prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run(createdAt, held.hold(COORDINATOR, child.id, asked).id)
    // The parent reports mid-turn, and the coordinator reads the question before that turn ends.
    db.dispatchCompletion.completeDispatch(parent.id)
    db.inbox.markAsRead([asked], { kind: 'terminal', handle: COORDINATOR })
    await held.settle()
    await held.endTurn(PARENT)
    expect(held.told()).toBe(told)
  }
)
