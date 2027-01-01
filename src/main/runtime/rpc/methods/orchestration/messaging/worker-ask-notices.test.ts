import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { retireCoordinatorChatRuns } from '../../../../orchestration/db/runs/retired-coordinator-runs'
import { handOverCoordinatorChatRuns } from '../../../../orchestration/db/runs/run-coordinator-handover'
import { startRestingQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { caller, DOCS_CHAT, RANGER_CHAT, WORKER } from './bot-recipient.test-fixture'
import { workerAskNotices } from './worker-ask-notices'
import { installQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler-install'
import { AgentHookServer } from '../../../../../agent-hooks/server/agent-hook-server'
import { CODEX_ASYNC_QUESTION_TOOL } from '#shared/native-chat/input/questions/codex-async-question-input'
import { importFederatedControlMessage } from '../../../../orchestration/legacy-remote/federation-control-message'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { QuestionPartyReads } from '../../../../orchestration/mailbox/questions/question-party-facts'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type { StatusRowMutationListener } from '../../../../../agent-hooks/server/rows/status-subscribers'
import { AgentTransitionDetector } from '../../../../../agent-hooks/observations/agent-transition-detector'
import { AgentQuestionChecks } from '../../../../agent-session/bots/agent-question-checks'
import { StructuredAgentSessionLaunchContinuationOnce } from '../../../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { StartupWorkerAuthorityRestore } from '../../../../orchestration/terminal-authority/startup-worker-authority-restore'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'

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
  let turn: boolean | 'awaits-person' = true
  const { reconciler, stop } = startRestingQuestionReconciler(
    db,
    async (taker) => workerAskNotices(runtime, taker),
    { chatRunning: async () => turn }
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

/** Whether Orca's notice leaves the asker free to wait, as it may only while its coordinator is there. */
const mayWaitForUser = (db: OrchestrationDb, questionId: string) =>
  db.inbox
    .getAllMessages(`dispatch:${db.questions.getQuestion(questionId)?.dispatch_id}`)
    .some(({ body }) => body.includes('may be asking the user'))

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
  { prompted: true, end: 'ends its turn' },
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
      working: true,
      succeeded: false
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
    } else if (end === 'ends its turn') {
      terminal = { ...working, working: false, succeeded: true }
      reconciler.terminalChanged('terminal:term_coord', false)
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
    expect(mayWaitForUser(db, message.id)).toBe(end === 'ends its turn')
  }
)

/** A starting Orca whose last run left an ask with a terminal coordinator that still works. */
function setupTerminalCoordinator(hookless = false) {
  const harness = createOrchestrationRpcHarness()
  const { db, runtime, activeRunId: runId = '' } = harness.setup()
  const paneKey = harness.coordinatorPaneKey
  const row = (state: 'working' | 'done', extra: Partial<AgentStatusIpcPayload> = {}) => ({
    paneKey,
    worktreeId: 'wt-1',
    connectionId: null,
    receivedAt: 1,
    stateStartedAt: 1,
    prompt: '',
    agentType: 'claude' as const,
    state,
    mainAgent: { state, stateStartedAt: 1 },
    ...extra
  })
  let rows: AgentStatusIpcPayload[] = hookless ? [] : [row('working')]
  let rowChanged: StatusRowMutationListener = () => {}
  const agentTransitions = new AgentTransitionDetector({
    resolveTabWorktreeId: () => 'wt-1',
    subscribeToPtyExit: () => () => {},
    now: () => 1
  })
  agentTransitions.attach({
    getStatusSnapshot: () => rows,
    getStatusSnapshotForPane: () => rows,
    subscribeStatusRowMutations: (listener) => {
      rowChanged = listener
      return () => {}
    }
  })
  const title = (rawTitle: string) =>
    agentTransitions.noteTerminalSideEffects({
      ptyId: 'pty_coord',
      seq: 1,
      worktreeId: 'wt-1',
      paneKey,
      connectionId: null,
      facts: [{ kind: 'title', normalizedTitle: rawTitle, rawTitle }]
    })
  const terminal = {
    ptyId: 'pty_coord',
    handle: 'term_coord',
    paneKeys: [paneKey],
    // A shell that sets no title leaves the agent's last one standing.
    lastAgentStatus: 'working',
    lastAgentStatusObservedLive: true
  }
  let reconnected = false
  const read = () => (reconnected ? terminal : null)
  const startupWorkerAuthority = new StartupWorkerAuthorityRestore()
  startupWorkerAuthority.begin()
  const launch = new StructuredAgentSessionLaunchContinuationOnce()
  const deps = {
    mail: () => ({
      mailboxTerminals: { forHandle: read, forPty: read },
      orchestrationMailboxPointerDelivery: { handingOver: () => false },
      orchestrationStructuredMailboxPointerDelivery: {}
    }),
    records: {
      getTerminalHandleForPaneKey: () => 'term_coord',
      terminalIdentity: { handleTouches: { listenPty: () => () => {} } }
    },
    agents: { agentTransitions },
    input: { terminalInputHolds: { isAwaitingUserInput: () => false } },
    orchestration: { startupWorkerAuthority },
    chats: () => ({ structuredAgentSessionLaunchContinuation: launch }),
    host: {}
  }
  const task = db.tasks.createTask({ spec: 'Ship', runId })
  const { message } = db.questions.createQuestion({
    runId,
    dispatchId: createRootDispatch(db, task.id, 'term_worker').id,
    askerHandle: 'term_worker',
    question: 'Ship?'
  })
  db.inbox.markAsRead([message.id], { kind: 'terminal', handle: 'term_coord' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are all the parts a terminal question reads.
  const checks = new AgentQuestionChecks(deps as never)
  checks.start(db, async (taker) => workerAskNotices(runtime, taker))
  agentTransitions.seedRestoredRows()
  if (hookless) {
    title('⠋ Codex')
  }
  expect(agentTransitions.phaseOf(paneKey)).toBe('working')
  onTestFinished(() => {
    checks['stop']?.()
    harness.cleanup()
  })
  const told = async () => {
    await new Promise((resolve) => setImmediate(resolve))
    await checks.current()?.settled()
    return db.questions.getQuestion(message.id)?.told
  }
  const reconnect = () => {
    reconnected = true
    startupWorkerAuthority.finish()
  }
  const report = (next: AgentStatusIpcPayload) => {
    rows = [next]
    rowChanged({ before: { paneKey }, after: { paneKey } })
  }
  return { db, message, launch, reconnect, row, title, report, told }
}

it.each([
  { end: 'reports a success', mayWait: true },
  { end: 'only says it stopped', mayWait: false },
  { end: 'quits to its shell', mayWait: false },
  { end: 'has no hooks and its title goes idle', mayWait: false }
])('lets a worker wait only for a terminal coordinator that $end', async ({ end, mayWait }) => {
  const hookless = end.startsWith('has no hooks')
  const { db, message, launch, reconnect, row, title, report, told } =
    setupTerminalCoordinator(hookless)
  launch.start()
  expect(await told()).toBeNull()
  reconnect()
  expect(await told()).toBeNull()

  if (hookless) {
    title('Codex')
  } else if (end.startsWith('quits')) {
    report(row('done', { providerSessionOnly: true, agentEnded: true }))
  } else {
    const outcome = mayWait ? { outcome: 'success' as const } : {}
    report(row('done', { mainAgent: { state: 'done', stateStartedAt: 1, ...outcome } }))
  }
  expect(await told()).toBe('unanswered')
  expect(mayWaitForUser(db, message.id)).toBe(mayWait)
})

it('stops holding an ask when a start never brings its coordinator back', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { told } = setupTerminalCoordinator()
  expect(await told()).toBeNull()
  vi.advanceTimersByTime(120_000)
  expect(await told()).toBe('unanswered')
})

/** A send the agent took, and where its turn stands now. */
async function recordTurn(
  rig: QueuedMessageTestRig,
  id: string,
  state: 'running' | 'completed' | 'interrupted',
  outcome?: AgentJournalTurnOutcome
): Promise<void> {
  await rig.journal().appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...(state === 'running' ? { state } : { state, outcome, completedAt: HOST_TEST_NOW })
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  // The agent echoes a send only after its turn started, so no idle moment shows in between.
  await rig.settleAccepted(id, id)
}

async function setupChatQuestion({
  receives = true,
  ...options
}: { receives?: boolean } & Parameters<typeof createQueuedMessageTestRig>[0] = {}) {
  const harness = createOrchestrationRpcHarness()
  const { db, runtime } = harness.setup(false)
  const coordinator = caller(DOCS_CHAT)
  const rig = await createQueuedMessageTestRig({ sessionId: coordinator.sessionId, ...options })
  setStructuredAgentSessionHost(rig.host)
  const duringDecision = vi.fn()
  const { reconciler, stop } = installQuestionReconciler(db, {
    takersBack: Promise.resolve(),
    isShuttingDown: () => getStructuredAgentSessionHost() === null,
    reads: {
      liveSession: (root) => root,
      chatReceiving: () => (receives ? DOCS_CHAT : null),
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false,
      botDeleted: () => false
    },
    notices: async (taker) => {
      duringDecision()
      return workerAskNotices(runtime, taker)
    },
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalOfPty: () => null,
    terminalOfPane: () => null,
    subscribePtys: () => () => {},
    subscribePanes: () => () => {}
  })
  onTestFinished(async () => {
    stop()
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    harness.cleanup()
  })
  const run = db.runs.createRun({
    objective: 'Review',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: coordinator.orcaSessionId
  })
  const task = db.tasks.createTask({ spec: 'Ship', runId: run.id })
  const { message } = db.questions.createQuestion({
    runId: run.id,
    dispatchId: createRootDispatch(db, task.id, 'term_worker').id,
    askerHandle: 'term_worker',
    question: 'Ship?'
  })
  const told = () => db.questions.getQuestion(message.id)?.told
  const decided = async () => {
    await rig.host.collaboratorsForTests().clientDelivery.reobserveTurnEnd(DOCS_CHAT)
    await reconciler.settled()
  }

  return { db, rig, message, told, decided, reconciler, duringDecision }
}

/** A real chat that coordinates a worker and took its ask in a turn still running. */
async function setupAskedChat(options?: Parameters<typeof setupChatQuestion>[0]) {
  const chat = await setupChatQuestion(options)
  const { db, rig, message, decided, told } = chat
  const first = await rig.workingSend()
  await recordTurn(rig, first, 'running')
  db.inbox.markAsRead([message.id], { kind: 'session', sessionId: DOCS_CHAT })
  await decided()
  expect(told()).toBeNull()
  return { ...chat, first }
}

it("leaves an ask open when Orca stops during its chat coordinator's turn", async () => {
  const { told, reconciler, duringDecision } = await setupAskedChat()
  duringDecision.mockImplementationOnce(() => setStructuredAgentSessionHost(null))
  reconciler.decideAll()
  await reconciler.settled()
  expect(getStructuredAgentSessionHost()).toBeNull()
  expect(told()).toBeNull()
})

it.each([
  { end: 'answers', stillThere: true },
  { end: 'answers, but that turn fails', stillThere: false },
  { end: 'answers, but no result is recorded', stillThere: false },
  { end: 'answers, but that turn is cancelled', stillThere: false },
  { end: 'answers, but that turn is replaced', stillThere: false },
  { end: 'answers, but the agent dies', stillThere: false },
  { end: 'skips it', stillThere: true },
  { end: 'skips it while the bot is paused', stillThere: false },
  { end: 'closes the chat', stillThere: false }
])(
  "holds an ask while its chat coordinator's async question is open, until the person $end",
  async ({ end, stillThere }) => {
    const { db, rig, first, message, told, decided } = await setupAskedChat({
      receives: !end.includes('paused')
    })
    const card = await rig.journal().appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: `turn-of-${first}`, ordinal: 1 },
      {
        kind: 'message',
        role: 'assistant',
        blocks: [
          {
            type: 'tool-call',
            name: CODEX_ASYNC_QUESTION_TOOL,
            callId: 'ask',
            input: { questions: [{ title: 'Ship now?', options: ['Yes', 'No'] }] }
          }
        ]
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await recordTurn(rig, first, 'completed', 'success')
    await decided()
    expect(told()).toBeNull()

    if (end.startsWith('answers')) {
      const answer = await rig.workingSend()
      await recordTurn(rig, answer, 'running')
      await decided()
      expect(told()).toBeNull()
      const died = end.endsWith('dies')
      const outcomes: Record<string, AgentJournalTurnOutcome> = {
        answers: 'success',
        fails: 'failure',
        cancelled: 'cancellation',
        replaced: 'superseded'
      }
      const outcome = outcomes[end.split(' ').at(-1) ?? '']
      await recordTurn(rig, answer, died ? 'interrupted' : 'completed', outcome)
      await decided()
    } else if (end.startsWith('skips it')) {
      await rig.host.mutations.skipAsyncQuestions(DOCS_CHAT, card.itemId)
    } else {
      await rig.host.close(DOCS_CHAT, 'user-close')
    }
    await vi.waitFor(() => expect(told()).toBe('unanswered'))
    expect(mayWaitForUser(db, message.id)).toBe(stillThere)
  }
)

/** A chat coordinator that took an ask and ended its turn with this work still running. */
async function setupChatLeavingRunning(
  description: string,
  kind: 'command' | 'agent' | 'workflow' = 'command',
  childProvider?: 'opencode2'
) {
  const server = new AgentHookServer()
  const chat = await setupAskedChat({
    agent: 'claude',
    hostDeps: {
      statusSink: {
        publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
        forget: (subject) => server.dropStructuredStatus(subject),
        publishChildWork: (subject, items, provider, authority) =>
          server.structuredChildWork.ingest(subject, items, childProvider ?? provider, authority),
        readChildWorkRecords: (subject) => server.structuredChildWork.records(subject)
      }
    }
  })
  const handle = { idKind: 'task_id', id: 'task-1' } as const
  const child = {
    handle,
    kind,
    residency: 'background',
    state: 'working',
    description,
    stoppable: true
  } as const
  const publish = (
    ...work: Parameters<QueuedMessageTestRig['host']['publishChildWorkEvidence']>[1]
  ) => chat.rig.host.publishChildWorkEvidence(DOCS_CHAT, work)
  publish({ type: 'live', observedAt: Date.now(), child })
  await recordTurn(chat.rig, chat.first, 'completed', 'success')
  await chat.decided()
  const end = { type: 'ended', observedAt: Date.now(), handle, outcome: 'succeeded' } as const
  return { ...chat, publish, end }
}

it.each(['wake turn without answering', 'session end', '10 minutes without waking'] as const)(
  'holds an ask after an OpenCode subagent finishes, until %s',
  async (until) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    vi.setSystemTime(HOST_TEST_NOW)
    const chat = await setupChatLeavingRunning('Check the docs', 'agent', 'opencode2')
    const { told, publish, end, decided, rig } = chat
    expect(told()).toBeNull()
    const finishedAt = Math.max(HOST_TEST_NOW + 1, end.observedAt, Date.now())
    const flush = () =>
      rig.host.collaboratorsForTests().clientDelivery.drainChildWork(DOCS_CHAT).then(decided)
    publish({ ...end, observedAt: finishedAt })
    await flush()
    expect(told()).toBeNull()
    if (until === 'session end') {
      publish({ type: 'session-ended', observedAt: finishedAt + 1 })
      await flush()
    } else if (until.startsWith('10 minutes')) {
      vi.advanceTimersByTime(10 * 60_000)
    } else {
      const turn = { kind: 'turn', turnId: 'wake', state: 'completed', outcome: 'success' } as const
      await rig
        .journal()
        .appendItem(
          { provider: 'legacy', agent: 'opencode2', sessionId: DOCS_CHAT, recordId: 'wake' },
          { ...turn, startedAt: finishedAt + 1, completedAt: finishedAt + 2 },
          { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      await decided()
    }
    await vi.waitFor(() => expect(told()).toBe('unanswered'))
  }
)

it("holds an ask for a check its chat coordinator left running, until the coordinator's reaction to it answers nothing", async () => {
  const { rig, told, decided, end } = await setupChatLeavingRunning('npm test')
  expect(told()).toBeNull()
  const reacting = { owedTo: new Set(['the turn that left it']) }
  rig.host.publishChildWorkEvidence(DOCS_CHAT, [end], undefined, reacting)
  await decided()
  expect(told()).toBeNull()
  rig.host.publishChildWorkEvidence(DOCS_CHAT, [], undefined, { owedTo: undefined })
  await vi.waitFor(() => expect(told()).toBe('unanswered'))
})

it.each([
  { kind: 'command', until: 'is stopped' },
  { kind: 'command', until: 'has run for 30 minutes' },
  { kind: 'agent', until: 'has run for 30 minutes' },
  { kind: 'workflow', until: 'has run for 30 minutes' }
] as const)(
  'holds an ask for a background $kind its chat coordinator left running, until it $until',
  async ({ kind, until }) => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
      shouldAdvanceTime: true
    })
    const { told, publish, end } = await setupChatLeavingRunning('npm test', kind)
    expect(told()).toBeNull()
    if (until === 'is stopped') {
      publish(end)
    } else {
      vi.advanceTimersByTime(30 * 60_000)
    }
    await vi.waitFor(() => expect(told()).toBe('unanswered'))
  }
)

it('tells an ask at once when its chat coordinator only waits for mail in the background', async () => {
  const { told } = await setupChatLeavingRunning('orca orchestration check --wait')
  expect(told()).toBe('unanswered')
})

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
  const turn = (id: string, state: 'running' | 'completed') => recordTurn(rig, id, state)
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

it.each(['running', 'completed'] as const)(
  'decides an ask on a fresh read when its %s coordinator chat changes during the first',
  async (state) => {
    const { db, rig, message, told, reconciler } = await setupChatQuestion({ receives: false })
    const { clientDelivery, sessions } = rig.host.collaboratorsForTests()
    const session = sessions.get(DOCS_CHAT)!
    const id = await rig.workingSend()
    await rig.settleAccepted(id, id)
    const append = (ordinal: number, body: AgentJournalItemBody) =>
      rig
        .journal()
        .appendItem(
          { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: `turn-of-${id}`, ordinal },
          body,
          { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
    const turn = (now: 'running' | 'completed') =>
      append(0, {
        kind: 'turn',
        turnId: `turn-of-${id}`,
        startedAt: HOST_TEST_NOW,
        userItemId: agentJournalSubmissionKey(id),
        ...(now === 'running' ? { state: now } : { state: now, completedAt: HOST_TEST_NOW })
      })
    await turn(state)
    await clientDelivery.reobserveTurnEnd(DOCS_CHAT)

    // The next status read is overtaken: by a new row, or by a change nothing publishes.
    const { reads } = rig.journal()
    const observer = reads.observer.bind(reads)
    const overtaken = vi.spyOn(reads, 'observer').mockImplementationOnce(async (input) => {
      const answer = await observer(input)
      if (state === 'running') {
        await append(2, { kind: 'tool-call', name: 'Read', input: {}, state: 'completed' })
      } else {
        session.operationalRevision = (session.operationalRevision ?? 0) + 1
      }
      return answer
    })
    session.operationalRevision = (session.operationalRevision ?? 0) + 1
    db.inbox.markAsRead([message.id], { kind: 'session', sessionId: DOCS_CHAT })
    await vi.waitFor(() => expect(overtaken.mock.calls.length).toBeGreaterThan(1))
    await reconciler.settled()

    if (state === 'running') {
      await clientDelivery.reobserveTurnEnd(DOCS_CHAT)
      await reconciler.settled()
      expect(told()).toBeNull()
      await turn('completed')
    }
    await vi.waitFor(() => expect(told()).toBe('unanswered'))
  }
)
