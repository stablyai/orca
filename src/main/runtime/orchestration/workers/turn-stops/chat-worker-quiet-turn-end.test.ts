import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionBackgroundTask } from '#shared/agent-session/background-tasks/agent-session-background-task-wire'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OPENCODE_REACTIVE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import type { AgentJournalApprovalItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import type { ProviderTimelineEvent } from '../../../../native-chat/agent-session-timeline/provider-timeline-event'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_NOW } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentSessionTurnCompletionFeed } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import { ChatWorkerModelWait } from './chat-worker-model-wait'
import { reportChatWorkerProviderDeath } from './chat-worker-provider-death'
import { chatWorkerTurnStopReporter, observeChatWorkerWorking } from './chat-worker-turn-stops'
import { observeWorker } from './worker-presence-report'

const SESSION = testOrcaSessionId('2f6d8b13-4a7c-4e95-b1d0-9c3e5a7f2b48')
const THREAD = 'ses_1'
const SECOND = 1_000
const MINUTE = 60 * SECOND

const disposals: (() => unknown)[] = []

/** Only the timers under test run on it: the host's journal reader starts on a real deadline. */
function createClock() {
  const timers = new Map<object, { at: number; run: () => void }>()
  let now = HOST_TEST_NOW
  const setTimer = (run: () => void, delayMs = 0) => {
    const timer = { unref: () => {} }
    timers.set(timer, { at: now + delayMs, run })
    return timer
  }
  const clearTimer = (timer: object) => void timers.delete(timer)
  return {
    now: () => now,
    schedule: (run: () => void, delayMs: number) => {
      const timer = setTimer(run, delayMs)
      return () => clearTimer(timer)
    },
    /** Timers the lane sets while `run` is on the stack go on this clock. */
    capture: (run: () => void) => {
      vi.stubGlobal('setTimeout', setTimer)
      vi.stubGlobal('clearTimeout', clearTimer)
      try {
        run()
      } finally {
        vi.unstubAllGlobals()
      }
    },
    advanceTo: (at: number) => {
      const due = [...timers].filter(([, timer]) => timer.at <= at)
      const next = due.toSorted(([, a], [, b]) => a.at - b.at)[0]
      now = next ? next[1].at : at
      if (next) {
        timers.delete(next[0])
      }
      return next?.[1].run
    }
  }
}

afterEach(async () => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
  for (const dispose of disposals.splice(0).toReversed()) {
    await dispose()
  }
})

function openDispatch(waitingForMail = false) {
  const db = new OrchestrationDb(':memory:')
  disposals.push(() => db.close())
  const run = db.runs.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const dispatch = createRootDispatch(
    db,
    db.tasks.createTask({ spec: 'work', runId: run.id }).id,
    formatOrcaSessionAddress(SESSION)
  )
  const deps = { getDb: () => db, notify: () => {}, isWaitingForMail: () => waitingForMail }
  return { db, run, dispatch, deps }
}

async function startWorker(botHome = false) {
  const { db, run, dispatch, deps } = openDispatch()
  const clock = createClock()
  // A watch reads the running turn when it starts; only then can it tell how that turn ended.
  let watchReading = false
  const journal: ChatModelWaitJournal = {
    observe: (sessionId, onItems, onSeed) => {
      watchReading = true
      const release = hostJournal.observe(sessionId, onItems, (state) => {
        onSeed(state)
        watchReading = false
      })
      return () => {
        watchReading = false
        release()
      }
    }
  }
  const watch = new ChatWorkerModelWait(deps, journal, clock.schedule, clock.now)
  disposals.push(() => watch.dispose())
  let status: string | null = null
  let turnRuns: boolean | undefined
  const rig: QueuedMessageTestRig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    beforeAttach: (host) =>
      void host.subscribeTurnCompletions({
        id: 'observed-turns',
        emit: () => {},
        onObserved: (_sessionId, running) => {
          turnRuns = running
        }
      }),
    hostDeps: {
      isBotHome: () => botHome,
      onSessionStatusChanged: (summary) => {
        if (summary.status === status) {
          return
        }
        status = summary.status
        watch.observe(SESSION, summary.status)
        if (summary.status === 'working') {
          observeChatWorkerWorking(SESSION, deps)
        }
      },
      onIdleProviderDeath: (death) => reportChatWorkerProviderDeath(death, deps)
    }
  })
  disposals.push(() => rig.dispose())
  setStructuredAgentSessionHost(rig.host)
  const { sessions } = rig.host.collaboratorsForTests()
  await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
  const child = sessions.get(SESSION)?.child
  const sink = providerTimelineSink(rig.providerEvents())
  if (!child?.generation || !sink) {
    throw new Error('expected the attached provider')
  }
  const lastMessageReads = vi.spyOn(rig.host.reads, 'lastAssistantMessage')
  let completions = 0
  const reporter = chatWorkerTurnStopReporter(
    { ...deps, chatTurnEndInferred: watch.turnEndInferred },
    clock.schedule
  )
  disposals.push(() => reporter.stop())
  rig.host.subscribeTurnCompletions({
    id: 'turn-attention',
    includePrompts: true,
    emit: (event) => {
      void reporter.onTurnAttention(event, rig.host.readStatusSummary)
      completions += event.type === 'completion' ? 1 : 0
    }
  })
  const lane = new AcpStructuredLane({
    sink,
    sessionId: SESSION,
    agent: 'opencode',
    agentName: 'OpenCode',
    generation: child.generation,
    providerSessionId: THREAD,
    dialect: OPENCODE_REACTIVE_ACP_DIALECT,
    logger: recordingStructuredAgentSessionLogger().logger,
    onInputAccepted: () => {},
    onFailed: expect.unreachable,
    now: clock.now
  })
  disposals.push(() => lane.dispose())

  let watchReadHeld = false
  const settle = async () => {
    lane.flush()
    await sink.written?.()
    // The chat's status and the watch each read the journal some time after the write.
    await eventually(async () => {
      const work = await rig.host.currentWork(SESSION)
      expect(turnRuns).toBe(work?.working())
      expect(watchReading).toBe(watchReadHeld)
    })
  }
  // The first status a chat is seen in is its baseline: a turn that ended before it is never reported.
  await settle()
  const worker = {
    db,
    run,
    dispatch,
    host: rig.host,
    journal: sessions.get(SESSION)!.journal,
    chatStatus: () => status,
    holdWatchRead: (held: boolean) => {
      watchReadHeld = held
    },
    say: async (text: string, messageId: string) => {
      const update = {
        sessionUpdate: 'agent_message_chunk',
        messageId,
        content: { type: 'text', text }
      }
      clock.capture(() =>
        lane.apply(
          lane.translator.notification('session/update', { sessionId: THREAD, update }, clock.now())
        )
      )
      await settle()
    },
    apply: async (event: ProviderTimelineEvent) => {
      clock.capture(() => lane.apply([event]))
      await settle()
    },
    now: clock.now,
    /** Ends a turn and lets the reporter finish reading its last message before the clock moves. */
    endTurn: async (turn: string) => {
      const before = completions
      await worker.apply({
        type: 'turn.end',
        turn,
        state: 'completed',
        outcome: 'success',
        at: clock.now()
      })
      await eventually(() => expect(completions).toBeGreaterThan(before))
      await Promise.all(lastMessageReads.mock.results.map(({ value }) => value))
      await new Promise(setImmediate)
    },
    report: (subject: string) =>
      db.messages.insertMessage({
        from: `dispatch:${dispatch.id}`,
        to: `run:${run.id}`,
        subject,
        type: 'status',
        runId: run.id
      }),
    advance: async (ms: number) => {
      const until = clock.now() + ms
      for (let run = clock.advanceTo(until); run; run = clock.advanceTo(until)) {
        clock.capture(run)
        await settle()
      }
    },
    exit: async () => {
      await rig.host.handleAdapterEvent({
        type: 'ended',
        sessionId: SESSION,
        cause: 'unexpected-exit',
        reason: 'provider process exited',
        fence: child.fence,
        acquisitionGeneration: child.generation!,
        observedAt: clock.now()
      })
      await settle()
    },
    mail: () =>
      db.runDeliveries
        .getUnreadRunMailbox(run.id, 100, ['escalation'])
        .map(({ subject }) => subject),
    escalations: () => db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation'])
  }
  return worker
}

// #78936: OpenCode sends no end for a turn it starts itself, so a silent model looks finished.
it('reports a silent self-started turn as silence, never as a stop', async () => {
  const worker = await startWorker()
  await worker.say('Checking the result.', 'msg_1')
  await worker.advance(20 * SECOND)
  expect(worker.chatStatus()).toBe('idle')
  await worker.advance(8 * MINUTE)
  expect(worker.mail()).toEqual([])

  // The model answers after all, so the silence starts over once that turn ends too.
  await worker.say('It passed.', 'msg_2')
  await worker.advance(9 * MINUTE)
  expect(worker.mail()).toEqual([])
  await worker.advance(MINUTE + 20 * SECOND)
  expect(worker.mail()).toEqual(['Worker has made no progress'])
  await worker.advance(180 * MINUTE)
  expect(worker.mail()).toEqual(['Worker has made no progress'])
})

it('stays quiet about a worker that reported in the turn silence ended', async () => {
  const worker = await startWorker()
  await worker.say('Checking the result.', 'msg_1')
  worker.report('Waiting for your go-ahead')
  await worker.advance(60 * MINUTE)
  expect(worker.mail()).toEqual([])
})

it('stays quiet when silence ends a later turn with nothing new for the coordinator', async () => {
  const worker = await startWorker()
  await worker.say('Checking the result.', 'msg_1')
  worker.report('Waiting for your go-ahead')
  await worker.advance(MINUTE)
  await worker.say('ok', 'msg_2')
  await worker.advance(60 * MINUTE)
  expect(worker.mail()).toEqual([])
})

it('still reports a confirmed end right away, also after an inferred one', async () => {
  const worker = await startWorker()
  await worker.say('Checking the result.', 'msg_1')
  await worker.advance(MINUTE)
  expect(worker.mail()).toEqual([])

  await worker.apply({ type: 'turn.open', turn: 'prompt', at: worker.now() })
  await worker.apply({
    type: 'turn.end',
    turn: 'prompt',
    state: 'completed',
    outcome: 'success',
    at: worker.now()
  })
  await worker.advance(2 * SECOND)
  expect(worker.mail()).toEqual(['Worker ended its turn'])
  await worker.advance(30 * MINUTE)
  expect(worker.mail()).toEqual(['Worker ended its turn'])
})

it('reports only the exit when the provider dies after an inferred end', async () => {
  const worker = await startWorker()
  await worker.say('Checking the result.', 'msg_1')
  await worker.advance(MINUTE)
  await worker.exit()
  const exited = worker.mail()
  expect(exited).toHaveLength(1)
  await worker.advance(30 * MINUTE)
  expect(worker.mail()).toEqual(exited)
})

it('keeps a silent turn end inferred when the initial running-turn lookup finishes or fails after the end', async () => {
  for (const fail of [false, true]) {
    const worker = await startWorker()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const readRunningTurn = worker.journal.reads.runningTurn.bind(worker.journal.reads)
    vi.spyOn(worker.journal.reads, 'runningTurn').mockImplementationOnce(async (options) => {
      started.resolve()
      const running = await readRunningTurn(options)
      await release.promise
      if (fail) {
        throw new Error('reader start failed')
      }
      return running
    })

    worker.holdWatchRead(true)
    await worker.say('Checking the result.', 'msg_1')
    await started.promise
    await worker.advance(20 * SECOND)
    expect(worker.chatStatus()).toBe('idle')
    expect(worker.mail()).toEqual([])

    worker.holdWatchRead(false)
    release.resolve()
    await worker.advance(8 * MINUTE)
    expect(worker.mail()).toEqual([])
    await worker.advance(3 * MINUTE)
    expect(worker.mail()).toEqual(['Worker has made no progress'])
    await worker.advance(180 * MINUTE)
    expect(worker.mail()).toEqual(['Worker has made no progress'])
  }
})

// A notice here would call a worker stopped whose next turn is already on its way.
it('reports a finish a command follows at once, unless a background task or queued message brings the next turn', () => {
  const mailAfterFinish = (backgroundTasks: AgentSessionBackgroundTask[], queued = false) => {
    const { db, run, deps } = openDispatch()
    const clock = createClock()
    const reporter = chatWorkerTurnStopReporter(
      { ...deps, chatHasQueuedMessages: () => queued },
      clock.schedule
    )
    disposals.push(() => reporter.stop())
    void reporter.onTurnAttention(
      {
        type: 'completion',
        completion: {
          scope: {
            executionHostId: 'local',
            workspaceId: 'workspace',
            workspaceKind: 'git-worktree',
            wslDistro: null
          },
          sessionId: SESSION,
          turnId: 'turn',
          outcome: 'success',
          completedAt: clock.now()
        }
      },
      () => ({ status: 'working', commandOnly: true, backgroundTasks })
    )
    clock.advanceTo(clock.now() + 2 * SECOND)?.()
    return db.runDeliveries
      .getUnreadRunMailbox(run.id, 100, ['escalation'])
      .map((mail) => mail.subject)
  }
  expect(mailAfterFinish([])).toEqual(['Worker ended its turn'])
  expect(mailAfterFinish([{ id: 'task', kind: 'command', stoppable: true }])).toEqual([])
  expect(mailAfterFinish([], true)).toEqual([])
})

// #93246: a prompt left out waits unseen, since nothing raises it again.
it.each([false, true])('reports each approval of a burst once, mail wait %s', async (waiting) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { db, run, deps } = openDispatch(waiting)
  const location = {
    executionHostId: 'local' as const,
    workspaceId: 'workspace',
    workspaceKind: 'git-worktree' as const,
    wslDistro: null
  }
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    sessions: new Map([
      [
        SESSION,
        {
          journal: { cursor: () => ({ epoch: 'e', sequence: 0 }), isClosed: false },
          params: { location }
        }
      ]
    ]),
    now: () => HOST_TEST_NOW,
    reobserve: () => {},
    readStatusState: async () => null,
    readChildWork: () => undefined
  })
  disposals.push(() => feed.clear())
  const approval = (title: string, state: 'pending' | 'resolved'): AgentJournalApprovalItem => ({
    kind: 'approval',
    title,
    detail: null,
    options: [
      { id: 'allow', label: 'Allow', intent: 'allow_once' },
      { id: 'deny', label: 'Deny', intent: 'reject_once' }
    ],
    resolution: { state, selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  })
  const reporter = chatWorkerTurnStopReporter(
    deps,
    undefined,
    async (_sessionId, promptId) => ({
      revision: 1,
      body: approval(promptId, promptId === 'answered-in-read' ? 'resolved' : 'pending')
    }),
    () => () => {}
  )
  disposals.push(() => reporter.stop())
  feed.subscribe({
    id: 'turn-attention',
    includePrompts: true,
    includeRaisedTogether: true,
    emit: (event) => void reporter.onTurnAttention(event, () => ({ status: 'attention' }))
  })
  const alerted: string[] = []
  feed.subscribe({
    id: 'notifications',
    includePrompts: true,
    userNotifications: true,
    emit: (event) => void (event.type === 'prompt' && alerted.push(event.prompt.promptId))
  })
  const observe = (sequence: number, pendingPromptIds: string[]) =>
    feed.observeProjection(SESSION, {
      epoch: 'e',
      sequence,
      state: {
        summary: { status: 'attention', latestPrompt: 'work' },
        latestRequest: {
          kind: 'turn',
          id: 'turn',
          turnState: 'running',
          outcome: null,
          settledAt: undefined
        },
        owesWork: true,
        pendingPromptIds
      }
    })
  const open = ['one', 'two', 'three', 'four', 'five']
  observe(1, [])
  observe(2, ['answered-in-hold', 'one', 'answered-in-read', ...open.slice(1)])
  observe(3, ['one', 'answered-in-read', ...open.slice(1)])
  await vi.advanceTimersByTimeAsync(SECOND)

  const mail = db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation'])
  expect(mail.map(({ subject }) => subject)).toEqual(
    open.map(() => 'Worker is waiting for permission')
  )
  expect(mail.map(({ payload }) => JSON.parse(payload ?? '').approval.approvalId)).toEqual(open)
  expect(alerted).toEqual(['one'])
})

it('reports a chat turn end with its whole last message after a reply, once per coordinator message, and holds for waiting questions or worker_done', async () => {
  const worker = await startWorker()
  const fullReply = `Finished checking the repository. ${'Detailed findings across alpha and beta modules. '.repeat(8)}Tail marker END_OF_FULL_MESSAGE.`
  expect(fullReply.length).toBeGreaterThan(300)
  const finishTurn = async (turn: string, text: string, duringTurn?: () => void) => {
    await worker.apply({ type: 'turn.open', turn, at: worker.now() })
    duringTurn?.()
    await worker.apply({
      type: 'item.close',
      item: `msg_${turn}`,
      join: { turn },
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
    })
    await worker.endTurn(turn)
    await worker.advance(2 * SECOND)
  }

  // Turn 1: worker replies to coordinator AND ends cleanly with a >200-char last message.
  await finishTurn('t1', fullReply, () => worker.report('Replied with status update'))

  const first = worker.escalations()
  expect(first).toHaveLength(1)
  expect(first[0]?.subject).toBe('Worker ended its turn')
  expect(first[0]?.body).toContain(fullReply)
  expect(first[0]?.body).toContain('It did not send worker_done, so the task is still open.')
  expect(first[0]?.body).toContain("Don't answer just to acknowledge this.")

  // Turn 2 with no new coordinator mail: no second notice.
  await finishTurn('t2', 'Still here.')
  expect(worker.escalations()).toHaveLength(1)

  // Woken by its own background job, it replies again: still no second notice.
  const wake = worker.db.messages.insertMessage({
    from: 'orca:background-tasks',
    to: `dispatch:${worker.dispatch.id}`,
    subject: 'Your background task finished',
    type: 'status',
    runId: worker.run.id
  })
  worker.db.inbox.markAsReadAndDelivered([wake.id], { kind: 'orca' })
  await finishTurn('t2-wake', 'CI is still running.', () => worker.report('CI is still running'))
  expect(worker.escalations()).toHaveLength(1)

  // Coordinator sends mail -> worker asks a question -> held while waiting for its answer.
  const mail1 = worker.db.messages.insertMessage({
    from: 'term_coordinator',
    to: `dispatch:${worker.dispatch.id}`,
    subject: 'Next check',
    body: 'Check alpha.',
    type: 'status',
    runId: worker.run.id
  })
  worker.db.inbox.markAsReadAndDelivered([mail1.id], { kind: 'orca' })
  let questionId = ''
  await finishTurn('t3', 'Waiting for your answer.', () => {
    questionId = worker.db.questions.createQuestion({
      runId: worker.run.id,
      dispatchId: worker.dispatch.id,
      askerHandle: formatOrcaSessionAddress(SESSION),
      question: 'Which module first?'
    }).question.message_id
  })
  expect(worker.escalations()).toHaveLength(1)

  // Newer coordinator mail passes over the open question -> turn end reports and names the question.
  const mail2 = worker.db.messages.insertMessage({
    from: 'term_coordinator',
    to: `dispatch:${worker.dispatch.id}`,
    subject: 'Status update',
    body: 'Report modules.',
    type: 'status',
    runId: worker.run.id
  })
  worker.db.inbox.markAsReadAndDelivered([mail2.id], { kind: 'orca' })
  await finishTurn('t4', 'Modules are alpha and beta.')
  const afterQuestion = worker.escalations()
  expect(afterQuestion).toHaveLength(2)
  expect(afterQuestion[1]?.subject).toBe('Worker ended its turn')
  expect(afterQuestion[1]?.body).toContain(
    `It is still waiting for your answer to ${questionId}: \`orchestration reply --id ${questionId} --body '<answer>'\`.`
  )

  // Turn that sent worker_done (closing the dispatch) produces no notice.
  const mail3 = worker.db.messages.insertMessage({
    from: 'term_coordinator',
    to: `dispatch:${worker.dispatch.id}`,
    subject: 'Wrap up',
    body: 'Finish.',
    type: 'status',
    runId: worker.run.id
  })
  worker.db.inbox.markAsReadAndDelivered([mail3.id], { kind: 'orca' })
  await finishTurn('t5', 'All done.', () => {
    worker.db.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
      .run(worker.dispatch.id)
  })
  expect(worker.escalations()).toHaveLength(2)
})

it('sends the last message whole when a tool call and a background task follow it, and never part of a dispatch capability at the cut', async () => {
  const worker = await startWorker()
  const finishTurn = async (turn: string, text: string) => {
    await worker.apply({ type: 'turn.open', turn, at: worker.now() })
    await worker.apply({
      type: 'item.close',
      item: `msg_${turn}`,
      join: { turn },
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
    })
    await worker.apply({
      type: 'item.close',
      item: `tool_${turn}`,
      join: { turn },
      body: { kind: 'tool-call', name: 'Bash', state: 'completed', input: {} }
    })
    await worker.apply({
      type: 'item.close',
      item: `task_${turn}`,
      join: { turn },
      body: {
        kind: 'message',
        role: 'system',
        blocks: [{ type: 'text', text: 'Background command "gh pr checks" finished' }]
      }
    })
    await worker.endTurn(turn)
    await worker.advance(2 * SECOND)
  }
  const capability = `dcap_${'k'.repeat(40)}`
  const answer = `${'alpha beta '.repeat(1_090)}${capability} and more words after it`
  expect(answer.indexOf(capability)).toBeLessThan(12_000)
  expect(answer.indexOf(capability) + capability.length).toBeGreaterThan(12_000)

  await finishTurn('t1', answer)

  const [notice] = worker.escalations()
  expect(notice?.body).toContain('alpha beta '.repeat(1_090).trim())
  expect(notice?.body).not.toContain('dcap_')

  // A cut that lands on a space still shows.
  const next = worker.db.messages.insertMessage({
    from: 'term_coordinator',
    to: `dispatch:${worker.dispatch.id}`,
    subject: 'Again',
    type: 'status',
    runId: worker.run.id
  })
  worker.db.inbox.markAsReadAndDelivered([next.id], { kind: 'orca' })
  await finishTurn('t1-cut', `${'a'.repeat(12_000)} TAIL`)
  expect(worker.escalations()[1]?.body).toContain(`${'a'.repeat(12_000)}…\n`)

  // To any agent but a bot, the quiet marker is ordinary words.
  const aboutMarker = 'Bots now print this line:\n\nNO_REPLY'
  await finishTurn('t2', aboutMarker)
  expect(await worker.host.reads.lastAssistantMessage(SESSION)).toBe(aboutMarker)
})

it("leaves a bot's quiet marker out of its last message", async () => {
  const worker = await startWorker(true)
  for (const [message, words] of [
    ['The answer is 4.\n\nNO_REPLY', 'The answer is 4.'],
    ['NO_REPLY', '']
  ] as const) {
    await worker.apply({
      type: 'item.close',
      item: `msg_${words.length}`,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: message }] }
    })
    expect(await worker.host.reads.lastAssistantMessage(SESSION)).toBe(words)
  }
})

it('still sends the chat notice with the preview when reading the last message fails, and keeps terminal workers as on main', async () => {
  const { db, run, deps } = openDispatch()
  const clock = createClock()
  const reporter = chatWorkerTurnStopReporter(
    {
      ...deps,
      readChatLastMessage: async () => {
        throw new Error('journal read failed')
      }
    },
    clock.schedule
  )
  disposals.push(() => reporter.stop())
  void reporter.onTurnAttention(
    {
      type: 'completion',
      completion: {
        scope: {
          executionHostId: 'local',
          workspaceId: 'workspace',
          workspaceKind: 'git-worktree',
          wslDistro: null
        },
        sessionId: SESSION,
        turnId: 'turn-fallback',
        outcome: 'success',
        completedAt: clock.now()
      }
    },
    () => ({ status: 'idle', lastAssistantMessage: 'Preview fallback text' })
  )
  await Promise.resolve()
  clock.advanceTo(clock.now() + 2 * SECOND)?.()

  const chatMail = db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation'])
  expect(chatMail).toHaveLength(1)
  expect(chatMail[0]?.subject).toBe('Worker ended its turn')
  expect(chatMail[0]?.body).toContain('Preview fallback text')

  // Terminal worker: a reply in the same turn still silences the stop report, and without a reply it keeps main's subject.
  const termReplied = createRootDispatch(
    db,
    db.tasks.createTask({ spec: 'term replied', runId: run.id }).id,
    'term_worker_1',
    'tab_w1:11111111-1111-4111-8111-111111111111'
  )
  db.messages.insertMessage({
    from: `dispatch:${termReplied.id}`,
    to: `run:${run.id}`,
    subject: 'Status',
    type: 'status',
    runId: run.id
  })
  expect(
    observeWorker(
      db,
      { kind: 'local', dispatch: termReplied },
      {
        presence: 'at-rest',
        fence: 'term:1',
        legacyStopKey: 'term:1',
        rest: {
          from: 'term_worker_1',
          reason: 'finished',
          turnStartedAt: Date.now() - 5_000,
          lastOutput: 'done'
        }
      },
      deps
    )
  ).toBe(false)

  const termSilent = createRootDispatch(
    db,
    db.tasks.createTask({ spec: 'term silent', runId: run.id }).id,
    'term_worker_2',
    'tab_w2:22222222-2222-4222-8222-222222222222'
  )
  expect(
    observeWorker(
      db,
      { kind: 'local', dispatch: termSilent },
      {
        presence: 'at-rest',
        fence: 'term:2',
        legacyStopKey: 'term:2',
        rest: { from: 'term_worker_2', reason: 'finished', lastOutput: 'silent end' }
      },
      deps
    )
  ).toBe(true)
  expect(
    db.runDeliveries
      .getUnreadRunMailbox(run.id, 100, ['escalation'])
      .map(({ from_handle, subject }) => [from_handle, subject])
  ).toEqual([
    [formatOrcaSessionAddress(SESSION), 'Worker ended its turn'],
    ['term_worker_2', 'Worker stopped without reporting']
  ])
})
