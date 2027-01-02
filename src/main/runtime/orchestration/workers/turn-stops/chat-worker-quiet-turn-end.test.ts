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

async function startWorker() {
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
  const reporter = chatWorkerTurnStopReporter(
    { ...deps, chatTurnEndInferred: watch.turnEndInferred },
    clock.schedule
  )
  disposals.push(() => reporter.stop())
  rig.host.subscribeTurnCompletions({
    id: 'turn-attention',
    includePrompts: true,
    emit: (event) => void reporter.onTurnAttention(event, rig.host.readStatusSummary)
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
  return {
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
        .map(({ subject }) => subject)
  }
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
  expect(worker.mail()).toEqual(['Worker stopped without reporting'])
  await worker.advance(30 * MINUTE)
  expect(worker.mail()).toEqual(['Worker stopped without reporting'])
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
  expect(mailAfterFinish([])).toEqual(['Worker stopped without reporting'])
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
