import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { retireCoordinatorChatRuns } from '../../../../orchestration/db/runs/retired-coordinator-runs'
import { handOverCoordinatorChatRuns } from '../../../../orchestration/db/runs/run-coordinator-handover'
import { startRestingQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { caller, DOCS_CHAT, RANGER_CHAT, WORKER } from './bot-recipient.test-fixture'
import { workerAskNotices } from './worker-ask-notices'
import { OrchestrationMailboxOwner } from '../../../../orchestration/mailbox/routing/mailbox-owner'
import { OrchestrationMailboxPointerHolds } from '../../../../orchestration/mailbox/terminal-pointer/mailbox-pointer-holds'
import { OrchestrationMailboxPointerState } from '../../../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { submitOrchestrationMailboxPointer } from '../../../../orchestration/mailbox/terminal-pointer/mailbox-pointer-submit'
import { rebindRestartedWorkerTerminal } from '../../../../orchestration/db/worker-dispatch/worker-restart-resume'
import { noteQuestionEdge } from '../../../../orchestration/db/messages/question-edges'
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
import {
  WRITE_ACCEPTED,
  writeRefused,
  type WriteSettlement
} from '#shared/terminal/pty/lifecycle/pty-write-settlement'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function setupCoordinator(terminalReads: Partial<QuestionPartyReads> = {}) {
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
    { chatRunning: async () => turn, ...terminalReads }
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
    const task = db.tasks.createTask({ spec: 'Ship', runId })
    const { message } = db.questions.createQuestion({
      runId,
      dispatchId: createRootDispatch(db, task.id, 'term_worker').id,
      askerHandle: 'term_worker',
      question: 'Ship?'
    })
    db.inbox.markAsRead([message.id], { kind: 'terminal', handle: 'term_coord' })
    await Promise.resolve()
    await reconciler.settled()

    terminal = prompt
    reconciler.terminalChanged('terminal:term_coord', false)
    await reconciler.settled()
    expect(db.questions.getQuestion(message.id)?.told).toBeNull()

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
    expect(db.questions.getQuestion(message.id)?.told).toBe('unanswered')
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

const PARENT_PANE = 'tab_parent:leaf_parent'
const PARENT_PROCESS = 'pty_parent:11111111-1111-4111-8111-111111111111'

/** A started worker, whose terminal a restart can replace. */
function startTerminalParent(db: OrchestrationDb, runId: string) {
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: db.tasks.createTask({ spec: 'Parent', runId }).id,
    startOptions: { topology: 'current', agent: 'codex' }
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: 'structworker_parent',
    paneKey: PARENT_PANE,
    processIncarnation: PARENT_PROCESS,
    worktreeId: 'repo::/tmp/repo',
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return dispatch
}

async function setupHeldHelper(
  from: string,
  parentAsks: boolean,
  terminalReads?: Partial<QuestionPartyReads>
) {
  const { db, run, reconciler, reply, endTurn } = setupCoordinator(terminalReads)
  await endTurn()
  const startWorker = (spec: string) =>
    createRootDispatch(
      db,
      db.tasks.createTask({ spec, runId: run.id }).id,
      `structworker_${spec.toLowerCase()}`
    )
  const parent = terminalReads ? startTerminalParent(db, run.id) : startWorker('Parent')
  if (!terminalReads) {
    db.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
      .run(caller(WORKER).orcaSessionId, parent.id)
  }
  const helper = startWorker('Helper')
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
    .run(parent.id, helper.id)
  const { message } = db.questions.createQuestion({
    runId: run.id,
    dispatchId: helper.id,
    askerHandle: 'structworker_helper',
    question: 'Ship it?',
    to: `dispatch:${parent.id}`
  })
  const parentQuestion = parentAsks
    ? db.questions.createQuestion({
        runId: run.id,
        dispatchId: parent.id,
        askerHandle: 'structworker_parent',
        question: 'May my helper ship it?'
      }).message
    : null
  db.messages.insertMessage({
    from,
    to: `dispatch:${helper.id}`,
    subject: 'Asking the owner',
    type: 'handoff',
    threadId: message.id,
    runId: run.id,
    senderDispatchId: parent.id
  })
  db.inbox.markAsRead(
    [message.id],
    terminalReads
      ? { kind: 'terminal', handle: 'structworker_parent' }
      : { kind: 'session', sessionId: WORKER }
  )
  await Promise.resolve()
  await reconciler.settled()
  const helperQuestion = () => db.questions.getQuestion(message.id)
  return { db, run, reconciler, reply, parent, helper, message, parentQuestion, helperQuestion }
}

it.each([
  { hold: "the worker's handle", from: 'structworker_parent' },
  { hold: 'its chat address', from: caller(WORKER).address }
])('rests a helper on the worker it asked, held from $hold, until that ends', async ({ from }) => {
  const { db, run, reconciler, parent, helper, message, helperQuestion } = await setupHeldHelper(
    from,
    true
  )
  expect(helperQuestion()?.told).toBe(null)
  expect(db.questions.awaitsAnswerToLatestQuestion(helper.id)).toBe(true)

  db.dispatchCompletion.completeDispatch(parent.id)
  await Promise.resolve()
  await reconciler.settled()
  expect(helperQuestion()).toMatchObject({ status: 'pending', told: 'unanswered' })
  expect(db.inbox.getMessageById(message.id)).toMatchObject({ to_handle: `run:${run.id}`, read: 0 })
  expect(db.questions.awaitsAnswerToLatestQuestion(helper.id)).toBe(false)
})

it('tells a helper whose parent holds its question with none of its own open', async () => {
  const { db, helper, helperQuestion } = await setupHeldHelper('structworker_parent', false)
  expect(helperQuestion()).toMatchObject({ status: 'pending', told: 'unanswered' })
  expect(db.questions.awaitsAnswerToLatestQuestion(helper.id)).toBe(false)
})

it("tells a held helper once its parent's own question is answered and it stops again", async () => {
  const { db, reconciler, reply, parent, parentQuestion, helperQuestion } = await setupHeldHelper(
    'structworker_parent',
    true
  )
  expect(helperQuestion()?.told).toBe(null)
  await reply(parentQuestion!.id)
  const answers = db.inbox.getUnreadMessages(`dispatch:${parent.id}`)
  db.inbox.markAsRead(
    answers.map(({ id }) => id),
    { kind: 'session', sessionId: WORKER }
  )
  reconciler.chatObserved(WORKER, false)
  await reconciler.settled()
  expect(helperQuestion()).toMatchObject({ status: 'pending', told: 'unanswered' })
})

async function setupTerminalParentAnswer() {
  const terminal = {
    ptyId: 'pty_parent',
    handle: 'structworker_parent',
    paneKeys: [PARENT_PANE],
    lastAgentStatus: 'idle' as const,
    lastAgentStatusObservedLive: true
  }
  const target = { terminal, processIncarnation: PARENT_PROCESS }
  const party = `terminal:${terminal.handle}`
  const state = new OrchestrationMailboxPointerState()
  let working = false
  const { db, run, reconciler, reply, parent, parentQuestion, helperQuestion } =
    await setupHeldHelper(terminal.handle, true, {
      terminal: () => ({
        ptyId: terminal.ptyId,
        paneKeys: terminal.paneKeys,
        asking: false,
        awaitsPerson: false,
        takesInput: true,
        working
      }),
      terminalHandingOver: (ptyId) => state.hasFlight(ptyId)
    })
  // Its working hook ended the wait for the turn that took the question.
  const observe = async (phase: 'working' | 'rest', observed = party) => {
    working = phase === 'working'
    reconciler.terminalChanged(observed, working)
    await reconciler.settled()
  }
  await observe('working')
  await observe('rest')
  expect(helperQuestion()?.told).toBeNull()

  type SubmitCheck = () => Promise<'submitted' | 'held in prompt'>
  async function submitAnswer(settlement: WriteSettlement, checkSubmit: SubmitCheck) {
    await reply(parentQuestion!.id)
    await submitMail(settlement, checkSubmit)
  }
  async function submitMail(settlement: WriteSettlement, checkSubmit: SubmitCheck) {
    const mailboxHandle = `dispatch:${parent.id}`
    const messages = db.inbox.getUnreadMessages(mailboxHandle)
    const ids = messages.map(({ id }) => id)
    const newestSequence = Math.max(...messages.map(({ sequence }) => sequence))
    const reservation = { ptyId: terminal.ptyId, processIncarnation: target.processIncarnation }
    db.mailboxPointers.stageMailboxPointerEnter(ids, reservation)
    db.mailboxPointers.markMailboxPointerWriteAttempted(ids, reservation)
    const flight = state.beginFlight(terminal.ptyId)
    state.setWatermark(mailboxHandle, newestSequence, terminal.ptyId, flight)
    await new Promise<void>((resolve) => {
      submitOrchestrationMailboxPointer(
        {
          mailboxOwner: new OrchestrationMailboxOwner({
            getDb: () => db,
            getTerminal: () => terminal,
            getTerminalProcessIncarnation: () => target.processIncarnation,
            onRoutedMessageTypes: () => undefined,
            onForeignMailboxRouted: () => undefined
          }),
          state,
          holds: new OrchestrationMailboxPointerHolds(
            {
              getDb: () => db,
              getRunningTurnStart: () => null,
              resolveSubmitTarget: () => target,
              onTerminalInput: () => () => undefined
            },
            () => undefined
          ),
          getRunningTurnStart: () => null,
          getDb: () => db,
          resolveSubmitTarget: () => target,
          isLeafPtyProvenAbsent: async () => false,
          isPtyAwaitingUserInput: () => false,
          writePty: () => settlement,
          armSubmitCheck: () => async () => (await checkSubmit()) === 'held in prompt',
          reportHeldNotice: () => undefined,
          settle: (ptyId, settled) => {
            state.settleFlight(ptyId, settled)
            noteQuestionEdge({ kind: 'pane', ptyId })
            resolve()
          },
          redrive: () => undefined
        },
        {
          mailboxHandle,
          messages,
          newestSequence,
          pointer: 'Mail waits',
          ptyId: terminal.ptyId,
          flight,
          expectedTarget: target
        }
      )
    })
    await Promise.resolve()
    await reconciler.settled()
  }
  return {
    db,
    run,
    reconciler,
    reply,
    parent,
    parentQuestion,
    observe,
    submitAnswer,
    submitMail,
    helperQuestion
  }
}

it("holds a helper through its terminal parent's answered turn before that shows as working", async () => {
  const { observe, submitAnswer, helperQuestion } = await setupTerminalParentAnswer()
  await submitAnswer(WRITE_ACCEPTED, async () => 'submitted')
  expect(helperQuestion()?.told).toBeNull()
  await observe('working')
  expect(helperQuestion()?.told).toBeNull()
  await observe('rest')
  expect(helperQuestion()?.told).toBe('unanswered')
})

it.each([
  { end: 'refused', settlement: writeRefused('provider_unavailable') },
  { end: 'left in the prompt', settlement: WRITE_ACCEPTED }
])("tells a held helper when its terminal parent's answer is $end", async ({ settlement }) => {
  const { submitAnswer, helperQuestion } = await setupTerminalParentAnswer()
  await submitAnswer(settlement, async () => 'held in prompt')
  expect(helperQuestion()?.told).toBe('unanswered')
})

it("tells a held helper when its terminal parent's turn ends before the submit check", async () => {
  const { observe, submitAnswer, helperQuestion } = await setupTerminalParentAnswer()
  await submitAnswer(WRITE_ACCEPTED, async () => {
    await observe('working')
    await observe('rest')
    expect(helperQuestion()?.told).toBeNull()
    return 'submitted'
  })
  expect(helperQuestion()?.told).toBe('unanswered')
})

it("keeps a terminal parent's accepted turn when later mail is refused before it shows", async () => {
  const { db, run, parent, observe, submitAnswer, submitMail, helperQuestion } =
    await setupTerminalParentAnswer()
  await submitAnswer(WRITE_ACCEPTED, async () => 'submitted')
  db.messages.insertMessage({
    from: 'term_other',
    to: `dispatch:${parent.id}`,
    subject: 'One more thing',
    type: 'handoff',
    runId: run.id
  })
  await submitMail(writeRefused('provider_unavailable'), async () => 'submitted')
  expect(helperQuestion()?.told).toBeNull()
  await observe('working')
  await observe('rest')
  expect(helperQuestion()?.told).toBe('unanswered')
})

it('keeps a hold across a restart until the resumed parent, once answered, stops', async () => {
  const { db, reconciler, reply, parent, parentQuestion, observe, helperQuestion } =
    await setupTerminalParentAnswer()
  rebindRestartedWorkerTerminal(db, {
    dispatchId: parent.id,
    handle: 'term_resumed',
    paneKey: 'tab_new:leaf_new',
    processIncarnation: 'pty_new:22222222-2222-4222-8222-222222222222'
  })
  await Promise.resolve()
  await reconciler.settled()
  expect(helperQuestion()?.told).toBeNull()

  await reply(parentQuestion!.id)
  db.inbox.markAsRead(
    db.inbox.getUnreadMessages(`dispatch:${parent.id}`).map(({ id }) => id),
    { kind: 'terminal', handle: 'term_resumed' }
  )
  await observe('working', 'terminal:term_resumed')
  await observe('rest', 'terminal:term_resumed')
  expect(helperQuestion()?.told).toBe('unanswered')
})
