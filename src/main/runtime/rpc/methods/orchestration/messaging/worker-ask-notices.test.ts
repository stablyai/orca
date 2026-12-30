import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { getQuestionTaker } from '../../../../orchestration/db/messages/mail-taker'
import { MAILBOX_POINTER_ENTER_ATTEMPTED } from '../../../../orchestration/db/messages/mailbox-pointer-enter-state'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { retireCoordinatorChatRuns } from '../../../../orchestration/db/runs/retired-coordinator-runs'
import { handOverCoordinatorChatRuns } from '../../../../orchestration/db/runs/run-coordinator-handover'
import { startRestingQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { caller, DOCS_CHAT, RANGER_CHAT, WORKER } from './bot-recipient.test-fixture'
import { workerAskNotices } from './worker-ask-notices'
import { importFederatedControlMessage } from '../../../../orchestration/legacy-remote/federation-control-message'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { QuestionPartyReads } from '../../../../orchestration/mailbox/questions/question-party-facts'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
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
  let turn: boolean | 'awaits-person' = true
  const { reconciler, stop } = startRestingQuestionReconciler(
    db,
    async (taker) => workerAskNotices(runtime, taker),
    { chatRunning: async () => turn, chatReceiving: () => coordinator.orcaSessionId }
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
    turn = true
    db.inbox.markAsRead([id], { kind: 'session', sessionId: DOCS_CHAT })
    await Promise.resolve()
    await reconciler.settled()
  }
  async function endTurn(awaitsPerson = false) {
    turn = awaitsPerson && 'awaits-person'
    reconciler.chatObserved(DOCS_CHAT, false)
    await reconciler.settled()
  }
  return { db, runtime, run, harness, reconciler, send, take, endTurn, reply }
}

type Hold = 'threaded' | 'unthreaded' | 'question' | 'prompt' | 'none'

function setup() {
  const { db, runtime, run, harness, reconciler, send, take, endTurn, reply } = setupCoordinator()
  const worker = caller(WORKER)
  const task = db.tasks.createTask({ spec: 'Ship', runId: run.id })
  const dispatch = createRootDispatch(db, task.id, worker.address)
  async function ask(hold: Hold, wait = true) {
    const answer = harness.call(
      'orchestration.ask',
      { from: worker.address, question: 'Ship?', wait, timeoutMs: 1000 },
      { runtime, orchestrationCaller: worker }
    )
    const id = db.runDeliveries.getUnreadRunMailbox(run.id)[0]!.id
    await take(id)
    if (hold !== 'none' && hold !== 'prompt') {
      const type = hold === 'question' ? 'question' : 'handoff'
      await send(dispatch.id, type, hold === 'unthreaded' ? undefined : id)
    }
    await endTurn(hold === 'prompt')
    return { id, answer }
  }
  const workerReply = (id: string) =>
    harness.call(
      'orchestration.reply',
      { from: worker.address, id, body: 'I lean to A' },
      { runtime, orchestrationCaller: worker }
    )
  return { db, run, reconciler, ask, reply, send, dispatch, workerReply }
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

function askWorkerQuestion(db: OrchestrationDb, runId: string): string {
  const task = db.tasks.createTask({ runId, spec: 'Ship' })
  const { message } = db.questions.createQuestion({
    runId,
    dispatchId: createRootDispatch(db, task.id, 'term_worker').id,
    askerHandle: 'term_worker',
    question: 'Ship?'
  })
  return message.id
}

function watchTerminalQuestions(db: OrchestrationDb, paneKey: string) {
  const { reconciler, stop } = startRestingQuestionReconciler(db, async () => () => 'held', {
    terminal: () => ({
      ptyId: 'pty_coord',
      paneKeys: [paneKey],
      working: true,
      takesInput: true,
      asking: false,
      awaitsPerson: false
    })
  })
  onTestFinished(stop)
  return reconciler
}

it('keeps a terminal pointer from triggering a reminder before the worker question is read', async () => {
  vi.stubEnv('ORCA_QUESTION_REMINDER_MINUTES', '10')
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const harness = createOrchestrationRpcHarness()
  const { db, activeRunId: runId = '' } = harness.setup()
  onTestFinished(() => harness.cleanup())
  const reconciler = watchTerminalQuestions(db, harness.coordinatorPaneKey)
  const id = askWorkerQuestion(db, runId)
  const unread = () => db.runDeliveries.getUnreadRunMailbox(runId)
  const taker = { kind: 'terminal', handle: 'term_coord' } as const
  const target = { ptyId: 'pty_coord', processIncarnation: 'coord' }
  const pointers = db.mailboxPointers
  pointers.stageMailboxPointerEnter([id], target)
  pointers.markMailboxPointerWriteAttempted([id], target)
  pointers.markMailboxPointerEnterAttempted([id], target)
  pointers.settleMailboxPointerEnter([id], target, [MAILBOX_POINTER_ENTER_ATTEMPTED], {
    taker,
    inTurn: true
  })
  expect(getQuestionTaker(db, id)).toBe('terminal:term_coord')
  await vi.advanceTimersByTimeAsync(900_000)
  await reconciler.settled()
  expect(unread()).toMatchObject([{ id }])

  db.inbox.markAsRead([id], taker)
  await vi.advanceTimersByTimeAsync(599_999)
  await reconciler.settled()
  expect(unread()).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  await reconciler.settled()
  expect(unread()).toMatchObject([{ thread_id: id }])
})

it('recovers an overdue ask once across restart and withdraws its unread reminder on answer', async () => {
  vi.stubEnv('ORCA_QUESTION_REMINDER_MINUTES', '10')
  vi.useFakeTimers({ toFake: ['Date'] })
  const dir = mkdtempSync(join(tmpdir(), 'orca-worker-ask-'))
  const harness = createOrchestrationRpcHarness()
  onTestFinished(() => {
    harness.cleanup()
    rmSync(dir, { recursive: true, force: true })
  })
  const { db, activeRunId: runId = '' } = harness.setup(true, null, join(dir, 'run.db'))
  const id = askWorkerQuestion(db, runId)
  const taker = { kind: 'terminal', handle: 'term_coord' } as const
  db.inbox.markAsRead([id], taker)
  vi.setSystemTime(Date.now() + 600_000)
  const reopened = harness.reopenDatabase()
  const reconciler = watchTerminalQuestions(reopened, harness.coordinatorPaneKey)
  await reconciler.settled()
  const unread = () => reopened.runDeliveries.getUnreadRunMailbox(runId)
  expect(unread()).toMatchObject([{ thread_id: id }])
  const consumerGeneration = reopened.runs.getRun(runId)!.consumer_generation
  reopened.runDeliveries.takeRunDelivery({ runId, consumerGeneration, taker })
  reconciler.decideAll()
  await reconciler.settled()
  expect(unread()).toEqual([])

  vi.setSystemTime(Date.now() + 600_000)
  reconciler.decideAll()
  await reconciler.settled()
  expect(unread()).toMatchObject([{ thread_id: id }])
  reopened.questions.answerQuestion({ runId, messageId: id, body: 'Yes', consumerGeneration })
  expect(unread()).toEqual([])
  expect(reopened.questions.getQuestion(id)?.answer_body).toBe('Yes')
})

it('does not send a second reminder on the same mailbox read when the first is overdue', async () => {
  vi.stubEnv('ORCA_QUESTION_REMINDER_MINUTES', '10')
  const { db, run, take, reconciler } = setupCoordinator()
  const id = askWorkerQuestion(db, run.id)
  const unread = () => db.runDeliveries.getUnreadRunMailbox(run.id)
  await take(id)
  await vi.advanceTimersByTimeAsync(600_000)
  await reconciler.settled()
  expect(unread()).toMatchObject([{ thread_id: id }])
  const first = unread()[0]!.id

  await vi.advanceTimersByTimeAsync(900_000)
  await reconciler.settled()
  expect(unread()).toMatchObject([{ id: first }])
  await take(first)
  expect(unread()).toEqual([])

  await vi.advanceTimersByTimeAsync(599_999)
  await reconciler.settled()
  expect(unread()).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  await reconciler.settled()
  expect(unread()).toMatchObject([{ thread_id: id }])
  expect(unread()[0]!.id).not.toBe(first)
})

it('withdraws a pending reminder when a different chat takes over the Run', async () => {
  vi.stubEnv('ORCA_QUESTION_REMINDER_MINUTES', '10')
  const { db, run, take, reconciler } = setupCoordinator()
  const id = askWorkerQuestion(db, run.id)
  await take(id)
  vi.setSystemTime(Date.now() + 600_000)
  reconciler.decideAll()
  await reconciler.settled()
  expect(db.runDeliveries.getUnreadRunMailbox(run.id)).toMatchObject([{ thread_id: id }])
  handOverCoordinatorChatRuns(db, caller(DOCS_CHAT).orcaSessionId, NEXT_CHAT)
  expect(db.runDeliveries.getUnreadRunMailbox(run.id)).toEqual([])
})

const REBINDS: [string, (db: OrchestrationDb, runId: string) => void][] = [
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
]

const HOLDS: Hold[] = ['threaded', 'prompt']

it.each(HOLDS.flatMap((hold) => REBINDS.map(([how, rebind]) => ({ hold, how, rebind }))))(
  'releases a $hold hold when its Run is $how',
  async ({ hold, rebind }) => {
    const { db, run, reconciler, ask } = setup()
    const held = await ask(hold)
    expect(db.questions.getQuestion(held.id)?.told).toBeNull()
    rebind(db, run.id)
    await Promise.resolve()
    await reconciler.settled()
    await expect(held.answer).resolves.toMatchObject({ told: 'unanswered', timedOut: false })
  }
)

it("rests a worker on its ask through its coordinator's hold, until other mail reaches it", async () => {
  const { db, ask, send, dispatch } = setup()
  const { id } = await ask('threaded', false)
  expect(db.inbox.getAllMessages(`dispatch:${dispatch.id}`)).toHaveLength(1)
  expect(db.questions.awaitsAnswerToLatestQuestion(dispatch.id)).toBe(true)
  await send(dispatch.id, 'question', id)
  expect(db.questions.awaitsAnswerToLatestQuestion(dispatch.id)).toBe(false)
})

it("ends a worker's rest on its ask once its coordinator replies further down the thread", async () => {
  const { db, run, ask, reply, dispatch, workerReply } = setup()
  await ask('threaded', false)
  await workerReply(db.inbox.getAllMessages(`dispatch:${dispatch.id}`)[0]!.id)
  expect(db.questions.awaitsAnswerToLatestQuestion(dispatch.id)).toBe(true)
  await reply(db.runDeliveries.getUnreadRunMailbox(run.id)[0]!.id, 'Go with A')
  expect(db.questions.awaitsAnswerToLatestQuestion(dispatch.id)).toBe(false)
})

it("ends a worker's rest on its ask once Orca tells it to decide", async () => {
  const { db, ask, dispatch } = setup()
  await ask('none', false)
  expect(db.questions.awaitsAnswerToLatestQuestion(dispatch.id)).toBe(false)
})

it("rests a paired worker on its ask through its coordinator's hold, but not Orca's notice", () => {
  const harness = createOrchestrationRpcHarness()
  const { db } = harness.setup(false)
  onTestFinished(() => harness.cleanup())
  const dispatchId = 'ctx_paired'
  db.remoteAttachments.createRemoteDispatchAttachment({
    runId: 'run_home',
    dispatchId,
    taskId: 'task_paired',
    homePeerFingerprint: 'home',
    protocolVersion: 5,
    runtimeEpoch: 'epoch',
    mutationReceipt: {
      callerFingerprint: 'home',
      requestId: 'attach',
      method: 'orchestration.federationAttachStart',
      payloadHash: 'hash'
    }
  })
  db.relayQueue.enqueueFederationRelay({
    dispatchId,
    direction: 'to_home',
    kind: 'question',
    payload: '{}',
    messageId: 'msg_asked',
    remoteQuestion: true
  })
  db.db.prepare("UPDATE remote_questions SET created_at = '2020-01-01 00:00:00'").run()
  const receive = (from: string) =>
    importFederatedControlMessage(db, {
      dispatchId,
      messageId: `msg_${from}`,
      payload: JSON.stringify({
        from,
        subject: 'Re: Question',
        body: '',
        type: 'status',
        threadId: 'msg_asked'
      })
    })
  receive('term_coord')
  expect(db.questions.awaitsAnswerToLatestQuestion(dispatchId)).toBe(true)
  receive('run:run_home')
  expect(db.questions.awaitsAnswerToLatestQuestion(dispatchId)).toBe(false)
})

it.each([
  { prompted: false, end: 'exits' },
  { prompted: true, end: 'exits' },
  { prompted: true, end: 'loses its Run' }
])(
  'holds an ask while its terminal coordinator asks a person (prompt first: $prompted), until it $end',
  async ({ prompted, end }) => {
    const harness = createOrchestrationRpcHarness()
    const { db, runtime, activeRunId: runId = '' } = harness.setup()
    const working = {
      ptyId: 'pty_coord',
      paneKeys: [harness.coordinatorPaneKey],
      asking: false,
      awaitsPerson: false,
      takesInput: true,
      working: true
    }
    const prompt = { ...working, awaitsPerson: true, takesInput: false, working: false }
    let terminal: ReturnType<QuestionPartyReads['terminal']> = prompted ? prompt : working
    const { reconciler, stop } = startRestingQuestionReconciler(
      db,
      async (taker) => workerAskNotices(runtime, taker),
      { terminal: () => terminal }
    )
    onTestFinished(() => {
      stop()
      harness.cleanup()
    })
    const id = askWorkerQuestion(db, runId)
    db.inbox.markAsRead([id], { kind: 'terminal', handle: 'term_coord' })
    await Promise.resolve()
    await reconciler.settled()

    terminal = prompt
    reconciler.terminalChanged('terminal:term_coord', false)
    await reconciler.settled()
    expect(db.questions.getQuestion(id)?.told).toBeNull()

    if (end === 'exits') {
      // Its exit names only the pty: the handle no longer resolves.
      terminal = null
      reconciler.ptyChanged('pty_coord')
    } else {
      db.runBindings.bindRun({
        runId,
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: NEXT_CHAT
      })
      await Promise.resolve()
    }
    await reconciler.settled()
    expect(db.questions.getQuestion(id)?.told).toBe('unanswered')
  }
)

it("asks the chat whose mail started a finished worker's turn once no one reads its Run", async () => {
  const harness = createOrchestrationRpcHarness()
  const { db, runtime } = harness.setup(false)
  const worker = caller(WORKER)
  const chat = caller(DOCS_CHAT)
  const rig = await createQueuedMessageTestRig({ sessionId: worker.sessionId })
  setStructuredAgentSessionHost(rig.host)
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    harness.cleanup()
  })
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(
    runtime.parts.mail.orchestrationStructuredMailboxPointerDelivery,
    'receiving'
  ).mockImplementation((mailbox) => (mailbox === chat.address ? DOCS_CHAT : null))
  const run = db.runs.createRun({
    objective: 'Review',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ spec: 'Ship', runId: run.id })
  const { id: dispatchId } = createRootDispatch(db, task.id, worker.address)
  // A real host, so handing a prompt to the agent moves it past where it was sent.
  const turn = async (id: string, state: 'running' | 'completed') => {
    await rig.settleAccepted(id, id)
    await rig.journal(worker.sessionId).appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
      {
        kind: 'turn',
        turnId: `turn-of-${id}`,
        startedAt: HOST_TEST_NOW,
        userItemId: agentJournalSubmissionKey(id),
        ...(state === 'running' ? { state } : { state, completedAt: HOST_TEST_NOW })
      },
      {
        fence: rig.store.requireWritableRecord(worker.sessionId).lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
  }
  await turn(await rig.workingSend(), 'completed')
  const report = { taskId: task.id, dispatchId, outcome: 'succeeded', result: 'done' } as const
  db.workerReports.settleWorkerReport(report)
  const messages = [{ messageId: 'msg_1', runId: run.id, from: chat.address }]
  const mail = {
    message: 'mail-notice',
    mailbox: worker.address,
    dispatchId: null,
    messages
  } as const
  const from = { kind: 'agent', senders: [], orchestration: mail } as const
  await turn(await rig.workingSend({ internal: true, from }), 'running')

  const answer = harness.call(
    'orchestration.ask',
    { from: worker.address, question: 'Slot A or B?', timeoutMs: 5000 },
    { runtime, orchestrationCaller: worker }
  )
  const asked = () => db.inbox.getUnreadMessages(chat.address)
  await vi.waitFor(() => expect(asked()).toHaveLength(1))
  await harness.call(
    'orchestration.reply',
    { id: asked()[0]!.id, body: 'Slot B' },
    { runtime, orchestrationCaller: chat }
  )
  await expect(answer).resolves.toMatchObject({ answer: 'Slot B' })
})
