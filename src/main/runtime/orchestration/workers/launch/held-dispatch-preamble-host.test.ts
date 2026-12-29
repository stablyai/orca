import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/dispatch-row-writer'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { sendStructuredWorkerPreamble } from '../../../rpc/methods/orchestration/structured-workers/orchestration-structured-worker-session'
import {
  chatTaskOperationId,
  sendChatTask
} from '../../../rpc/methods/orchestration/chat-task-delivery'
import { deliverWorkerDispatchPreamble } from '../../../rpc/methods/orchestration/worker/start/readiness/deliver-worker-dispatch-preamble'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { chooseSessionDispatchPreamble } from './held-dispatch-preamble'

const WORKER = 'orca_session_id:11111111-2222-4333-8444-555555555555'
const FULL = 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.'
const SHORT =
  'You are working inside Orca, a multi-agent IDE. This is a new task for you, the same dispatched worker.'
let rig: QueuedMessageTestRig | null = null
let db: OrchestrationDb | null = null
afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  db?.close()
  db = null
  await rig?.dispose()
  rig = null
})

// The real chat host and journal: the send's own operation and fence reach the choice, the window
// read returns that send, and a compaction the agent reports after it sends the full preamble again.
it('reads the chat journal for the send its agent took and any compaction after it (#45461)', async () => {
  const chat = await createQueuedMessageTestRig()
  rig = chat
  const orchestration = new OrchestrationDb(':memory:')
  db = orchestration
  const run = orchestration.runs.createRun({
    objective: 'worker follow-ups',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const threadId = () =>
    activeProviderContext(chat.store.getRecord(SESSION)!).head?.handle.nativeId ?? THREAD
  async function report(
    item: Parameters<ReturnType<typeof chat.providerEvents>['appendItem']>[1],
    turnId: string
  ) {
    chat
      .providerEvents()
      .appendItem({ provider: 'codex', threadId: threadId(), turnId, ordinal: 1 }, item, {
        turnScope: { kind: 'thread' }
      })
    chat.providerEvents().publish()
    await chat.providerEvents().written?.()
  }
  let previous: string | null = null
  /** A Dispatch into the chat; its agent takes the task and its turn ends, as after worker_done. */
  async function dispatch(spec: string): Promise<string> {
    const task = orchestration.tasks.createTask({ runId: run.id, spec })
    const context = orchestration.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: WORKER,
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    if (previous) {
      orchestration.db
        .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
        .run(previous, context.id)
    }
    previous = context.id
    let sent: { operationId: string; text: string } | null = null
    await sendStructuredWorkerPreamble({
      host: chat.host,
      sessionId: SESSION,
      dispatchId: context.id,
      preamble: async (operationId, fence) => {
        const chosen = await chooseSessionDispatchPreamble({
          db: orchestration,
          host: chat.host,
          dispatchId: context.id,
          sessionId: SESSION,
          operationId,
          fence,
          params: {
            taskId: task.id,
            dispatchId: context.id,
            taskSpec: spec,
            coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
            workerHandle: WORKER
          }
        })
        sent = { operationId, text: chosen.text }
        return chosen
      },
      from: { kind: 'agent', senders: [], orchestration: null },
      budgetMs: 250
    })
    const { operationId, text } = sent ?? { operationId: '', text: '' }
    await chat.settleAccepted(operationId, operationId)
    const turnId = `turn-${operationId}`
    await report(
      {
        kind: 'turn',
        turnId,
        state: 'completed',
        outcome: 'success',
        startedAt: HOST_TEST_NOW,
        completedAt: HOST_TEST_NOW + 1,
        userItemId: agentJournalSubmissionKey(operationId)
      },
      turnId
    )
    orchestration.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
      .run(context.id)
    return text.split('\n')[0]
  }

  expect(await dispatch('first task')).toBe(FULL)
  expect(await dispatch('second task')).toBe(SHORT)
  await report(
    { kind: 'status', text: 'Context compacted', presentation: 'compaction' },
    'compacted'
  )
  expect(await dispatch('third task')).toBe(FULL)
  expect(await dispatch('fourth task')).toBe(SHORT)
})

// The path follow-ups take: the worker start's own delivery into a chat, through `sendChatTask`, with
// the operation ID it derives from the Dispatch and `delivery: 'queue'`. A busy chat holds the task as
// a card, and the same Dispatch's send delivered again is replayed by the host, not refused as another
// payload under the same operation ID.
it('chooses the form inside the chat task send that follow-ups take (#45461)', async () => {
  const SESSION_ID = testOrcaSessionId('6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')
  const chat = await createQueuedMessageTestRig({ sessionId: SESSION_ID })
  rig = chat
  setStructuredAgentSessionHost(chat.host)
  await chat.store.setSessionTabVisibility(SESSION_ID, true)
  // The chat's agent is running, as in a chat that already worked on something.
  const started = await chat.workingSend()
  const orchestration = new OrchestrationDb(':memory:')
  db = orchestration
  const run = orchestration.runs.createRun({
    objective: 'worker follow-ups',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const assignee = formatOrcaSessionAddress(SESSION_ID)
  const runtime = new OrcaRuntimeService(null)
  vi.spyOn(runtime.parts.orchestration, 'getTerminalOrchestrationCliTarget').mockReturnValue({
    cliCommand: 'orca',
    runsOnNativeWindows: false
  })
  // What the host was asked to send, by operation ID.
  const sent = new Map<string, string>()
  const send = chat.host.send
  vi.spyOn(chat.host, 'send').mockImplementation((caller, mutation) => {
    const block = mutation.body.blocks[0]
    sent.set(mutation.envelope.clientOperationId, block?.type === 'text' ? block.text : '')
    return send(caller, mutation)
  })
  let previous: string | null = null
  const sends = new Map<string, { operationId: string; text: string }>()
  async function deliver(dispatchId: string) {
    const dispatch = orchestration.dispatches.getDispatchContextById(dispatchId)!
    // The host is asked to send under the operation ID the chat task send derives from the Dispatch.
    const operationId = chatTaskOperationId(dispatch)
    sent.delete(operationId)
    const delivering = deliverWorkerDispatchPreamble({
      runtime,
      db: orchestration,
      structuredSession: null,
      terminalHandle: assignee,
      dispatchId,
      dispatchDepth: dispatch.depth,
      runId: run.id,
      taskId: dispatch.task_id,
      taskSpec: `task for ${dispatchId}`,
      coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
      devMode: false,
      requestId: `request-${dispatchId}`
    })
    await eventually(async () => expect(sent.has(operationId)).toBe(true))
    sends.set(dispatchId, { operationId, text: sent.get(operationId)! })
    return (await delivering).structuredTurnStart
  }
  /** A follow-up Dispatch of the last one, which the worker finished. */
  function follow(spec: string): string {
    if (previous) {
      orchestration.db
        .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
        .run(previous)
    }
    const task = orchestration.tasks.createTask({ runId: run.id, spec })
    const context = orchestration.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: assignee,
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    if (previous) {
      orchestration.db
        .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
        .run(previous, context.id)
    }
    previous = context.id
    return context.id
  }
  /** The agent takes the send and its turn ends, as after worker_done. */
  async function finish(operationId: string): Promise<void> {
    await chat.settleAccepted(operationId, operationId)
    const turnId = `turn-${operationId}`
    chat.providerEvents().appendItem(
      {
        provider: 'codex',
        threadId:
          activeProviderContext(chat.store.getRecord(SESSION_ID)!).head?.handle.nativeId ?? THREAD,
        turnId,
        ordinal: 1
      },
      {
        kind: 'turn',
        turnId,
        state: 'completed',
        outcome: 'success',
        startedAt: HOST_TEST_NOW,
        completedAt: HOST_TEST_NOW + 1,
        userItemId: agentJournalSubmissionKey(operationId)
      },
      { turnScope: { kind: 'thread' } }
    )
    chat.providerEvents().publish()
    await chat.providerEvents().written?.()
  }
  /** Delivers it into the idle chat; the send waits until the agent takes it. */
  async function deliverTaken(dispatchId: string) {
    const delivering = deliver(dispatchId)
    const operationId = chatTaskOperationId(
      orchestration.dispatches.getDispatchContextById(dispatchId)!
    )
    await eventually(async () => {
      expect((await chat.submission(operationId))?.handedOverAt).toBeDefined()
    })
    await finish(operationId)
    return delivering
  }
  const firstLine = (dispatchId: string) => sends.get(dispatchId)!.text.split('\n')[0]
  await finish(started)

  // A worker start: Orca's structured worker chat takes the first task through its own send.
  const { dispatch: first } = orchestration.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'first task',
    taskRunId: run.id,
    startOptions: { agent: 'codex' }
  })
  const before = new Set(sent.keys())
  const starting = deliverWorkerDispatchPreamble({
    runtime,
    db: orchestration,
    structuredSession: {
      host: chat.host,
      identity: {
        handle: 'term_worker',
        sessionId: SESSION_ID,
        agent: 'codex',
        paneKey: 'tab_w:leaf_w',
        processIncarnation: 'inc_1',
        worktreeId: 'repo_1::/repo',
        hostScope: { kind: 'local', hostId: 'local' }
      },
      fence: chat.store.getRecord(SESSION_ID)!.lease.runtimeFence
    },
    terminalHandle: 'term_worker',
    dispatchId: first.id,
    dispatchDepth: first.depth,
    runId: run.id,
    taskId: first.task_id,
    taskSpec: 'first task',
    coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
    devMode: false,
    requestId: 'request-start',
    readinessTimeoutMs: 250
  })
  await eventually(async () => expect(sent.size).toBe(before.size + 1))
  const startedAs = [...sent.keys()].find((operationId) => !before.has(operationId))!
  sends.set(first.id, { operationId: startedAs, text: sent.get(startedAs)! })
  await starting
  await finish(startedAs)
  expect(firstLine(first.id)).toBe(FULL)
  previous = first.id

  const second = follow('second task')
  expect(await deliverTaken(second)).toEqual({ verdict: 'observed' })
  expect(firstLine(second)).toBe(SHORT)
  const shortText = sends.get(second)!.text

  // The person sends a message: the chat is working.
  await chat.workingSend()
  // The same send of the second Dispatch again: same text, so the host replays it.
  expect(await deliver(second)).toEqual({ verdict: 'observed' })
  expect(sends.get(second)!.text).toBe(shortText)

  // A follow-up into the busy chat waits as a card, so it carries the full preamble.
  const third = follow('third task')
  expect(await deliver(third)).toMatchObject({ verdict: 'unobserved', queued: true })
  expect(firstLine(third)).toBe(FULL)
})

it('refuses to deliver a chat follow-up abandoned while choosing its preamble', async () => {
  const SESSION_ID = testOrcaSessionId('7a2b3c4d-5e6f-4789-8abc-def012345678')
  const chat = await createQueuedMessageTestRig({ sessionId: SESSION_ID })
  rig = chat
  setStructuredAgentSessionHost(chat.host)
  await chat.store.setSessionTabVisibility(SESSION_ID, true)
  const orchestration = new OrchestrationDb(':memory:')
  db = orchestration
  const run = orchestration.runs.createRun({
    objective: 'abandon during preamble read',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const assignee = formatOrcaSessionAddress(SESSION_ID)
  const task = orchestration.tasks.createTask({ runId: run.id, spec: 'abandoned follow-up' })
  const dispatch = orchestration.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: assignee,
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })

  await expect(
    sendChatTask({
      db: orchestration,
      dispatch,
      from: { kind: 'agent', senders: [], orchestration: null },
      preamble: async (sessionId, operationId, fence) => {
        const text = await chooseSessionDispatchPreamble({
          db: orchestration,
          host: chat.host,
          dispatchId: dispatch.id,
          sessionId,
          operationId,
          fence,
          params: {
            taskId: task.id,
            dispatchId: dispatch.id,
            taskSpec: 'abandoned follow-up',
            coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
            workerHandle: assignee
          }
        })
        // Abandon commits while sendChatTask is awaiting the preamble chooser.
        orchestration.workerAbandonment.abandonWorkerDispatch(
          dispatch.id,
          'epoch-1',
          'term_coordinator'
        )
        return text
      }
    })
  ).rejects.toMatchObject({ code: 'dispatch_preamble_undelivered' })

  expect(await chat.submission(chatTaskOperationId(dispatch))).toBeUndefined()
})

it('refuses to deliver a chat follow-up when its worker begins stopping while choosing its preamble', async () => {
  const SESSION_ID = testOrcaSessionId('8b3c4d5e-6f70-489a-9bcd-ef0123456789')
  const chat = await createQueuedMessageTestRig({ sessionId: SESSION_ID })
  rig = chat
  setStructuredAgentSessionHost(chat.host)
  await chat.store.setSessionTabVisibility(SESSION_ID, true)
  const orchestration = new OrchestrationDb(':memory:')
  db = orchestration
  const run = orchestration.runs.createRun({
    objective: 'worker stopping during preamble read',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const assignee = formatOrcaSessionAddress(SESSION_ID)
  const { dispatch } = orchestration.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'stopping worker follow-up',
    taskRunId: run.id,
    startOptions: { agent: 'codex' }
  })
  orchestration.workerDispatches.markWorkerDispatchReady(dispatch.id)
  orchestration.db
    .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
    .run(SESSION_ID, dispatch.id)
  const loaded = orchestration.dispatches.getDispatchContextById(dispatch.id)!

  await expect(
    sendChatTask({
      db: orchestration,
      dispatch: loaded,
      from: { kind: 'agent', senders: [], orchestration: null },
      preamble: async (sessionId, operationId, fence) => {
        const text = await chooseSessionDispatchPreamble({
          db: orchestration,
          host: chat.host,
          dispatchId: loaded.id,
          sessionId,
          operationId,
          fence,
          params: {
            taskId: loaded.task_id,
            dispatchId: loaded.id,
            taskSpec: 'stopping worker follow-up',
            coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
            workerHandle: assignee
          }
        })
        // Worker stop begins while sendChatTask is awaiting the preamble chooser; dispatch stays open.
        orchestration.workerStops.beginWorkerStop(loaded.id, 'epoch-1')
        return text
      }
    })
  ).rejects.toMatchObject({ code: 'dispatch_preamble_undelivered' })

  expect(orchestration.workerDispatches.getWorkerDispatch(loaded.id)?.state).toBe('stopping')
  expect(await chat.submission(chatTaskOperationId(loaded))).toBeUndefined()
})

it('refuses to deliver a structured worker preamble abandoned while choosing its preamble', async () => {
  const SESSION_ID = testOrcaSessionId('9c4d5e6f-7081-49ab-9cde-f01234567890')
  const chat = await createQueuedMessageTestRig({ sessionId: SESSION_ID })
  rig = chat
  setStructuredAgentSessionHost(chat.host)
  const orchestration = new OrchestrationDb(':memory:')
  db = orchestration
  const run = orchestration.runs.createRun({
    objective: 'abandon structured worker during preamble read',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const { dispatch } = orchestration.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'abandoned structured start',
    taskRunId: run.id,
    startOptions: { agent: 'codex' }
  })
  const sendSpy = vi.spyOn(chat.host, 'send')
  let abandonedOpId: string | null = null

  await expect(
    sendStructuredWorkerPreamble({
      host: chat.host,
      sessionId: SESSION_ID,
      dispatchId: dispatch.id,
      preamble: async (operationId, fence) => {
        abandonedOpId = operationId
        const chosen = await chooseSessionDispatchPreamble({
          db: orchestration,
          host: chat.host,
          dispatchId: dispatch.id,
          sessionId: SESSION_ID,
          operationId,
          fence,
          params: {
            taskId: dispatch.task_id,
            dispatchId: dispatch.id,
            taskSpec: 'abandoned structured start',
            coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
            workerHandle: 'term_worker'
          }
        })
        // Abandon commits while awaiting preamble selection; live process and fence remain intact.
        orchestration.workerAbandonment.abandonWorkerDispatch(
          dispatch.id,
          'epoch-1',
          'term_coordinator'
        )
        return chosen
      },
      from: { kind: 'agent', senders: [], orchestration: null },
      admitting: () => {
        if (orchestration.workerDispatches.getWorkerDispatch(dispatch.id)?.state !== 'starting') {
          throw new Error('request_aborted')
        }
      },
      budgetMs: 250
    })
  ).rejects.toThrow('request_aborted')

  expect(sendSpy).toHaveBeenCalledTimes(1)
  expect(await chat.submission(abandonedOpId!)).toBeUndefined()
})

it('queues the full preamble if another turn starts between short selection and chat task admission', async () => {
  const SESSION_ID = testOrcaSessionId('ad5e6f70-8192-4abc-9def-012345678901')
  const chat = await createQueuedMessageTestRig({ sessionId: SESSION_ID })
  rig = chat
  setStructuredAgentSessionHost(chat.host)
  await chat.store.setSessionTabVisibility(SESSION_ID, true)
  const orchestration = new OrchestrationDb(':memory:')
  db = orchestration
  const run = orchestration.runs.createRun({
    objective: 'queue fallback on concurrent turn',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const assignee = formatOrcaSessionAddress(SESSION_ID)
  const finish = async (operationId: string) => {
    await chat.settleAccepted(operationId, operationId)
    const turnId = `turn-${operationId}`
    chat.providerEvents().appendItem(
      {
        provider: 'codex',
        threadId:
          activeProviderContext(chat.store.getRecord(SESSION_ID)!).head?.handle.nativeId ?? THREAD,
        turnId,
        ordinal: 1
      },
      {
        kind: 'turn',
        turnId,
        state: 'completed',
        outcome: 'success',
        startedAt: HOST_TEST_NOW,
        completedAt: HOST_TEST_NOW + 1,
        userItemId: agentJournalSubmissionKey(operationId)
      },
      { turnScope: { kind: 'thread' } }
    )
    chat.providerEvents().publish()
    await chat.providerEvents().written?.()
  }

  // First task lands in full and finishes cleanly so the follow-up qualifies for the short preamble.
  const task1 = orchestration.tasks.createTask({ runId: run.id, spec: 'first task' })
  const d1 = orchestration.dispatches.createDispatchContext({
    taskId: task1.id,
    assigneeHandle: assignee,
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  const op1 = chatTaskOperationId(d1)
  const send1 = sendChatTask({
    db: orchestration,
    dispatch: d1,
    from: { kind: 'agent', senders: [], orchestration: null },
    preamble: (sessionId, operationId, fence) =>
      chooseSessionDispatchPreamble({
        db: orchestration,
        host: chat.host,
        dispatchId: d1.id,
        sessionId,
        operationId,
        fence,
        params: {
          taskId: task1.id,
          dispatchId: d1.id,
          taskSpec: 'first task',
          coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
          workerHandle: assignee
        }
      })
  })
  await eventually(async () => expect((await chat.submission(op1))?.handedOverAt).toBeDefined())
  await finish(op1)
  await send1
  orchestration.db
    .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
    .run(d1.id)

  // Follow-up selects the short preamble while idle, then another send makes the chat busy before admission.
  const task2 = orchestration.tasks.createTask({ runId: run.id, spec: 'second task' })
  const d2 = orchestration.dispatches.createDispatchContext({
    taskId: task2.id,
    assigneeHandle: assignee,
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  orchestration.db
    .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
    .run(d1.id, d2.id)

  const delivery = await sendChatTask({
    db: orchestration,
    dispatch: d2,
    from: { kind: 'agent', senders: [], orchestration: null },
    preamble: async (sessionId, operationId, fence) => {
      const chosen = await chooseSessionDispatchPreamble({
        db: orchestration,
        host: chat.host,
        dispatchId: d2.id,
        sessionId,
        operationId,
        fence,
        params: {
          taskId: task2.id,
          dispatchId: d2.id,
          taskSpec: 'second task',
          coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
          workerHandle: assignee
        }
      })
      expect(chosen.text.split('\n')[0]).toBe(SHORT)
      expect(chosen.fallback).toBeDefined()
      // Intervening send becomes pending on the same runtime fence before d2 is admitted.
      await chat.workingSend()
      return chosen
    }
  })

  expect(delivery).toBe('queued')
  const history = await chat.host.history({ sessionId: SESSION_ID, direction: 'tail' })
  expect(history.ok).toBe(true)
  const card = history.ok
    ? history.page.queuedMessages?.find((m) => m.messageId === chatTaskOperationId(d2))
    : undefined
  const firstBlock = card?.body.blocks[0]
  expect(firstBlock?.type === 'text' ? firstBlock.text.split('\n')[0] : '').toBe(FULL)
})

it('falls back to the full preamble when an idle chat has a staged switch to another provider', async () => {
  const SESSION_ID = testOrcaSessionId('be6f7081-92a3-4bcd-8ef0-123456789012')
  const chat = await createQueuedMessageTestRig({
    sessionId: SESSION_ID,
    agent: 'claude',
    hostDeps: { isProviderSwitchReleased: () => true }
  })
  rig = chat
  await chat.store.setSessionTabVisibility(SESSION_ID, true)
  const orchestration = new OrchestrationDb(':memory:')
  db = orchestration
  const run = orchestration.runs.createRun({
    objective: 'provider switch fallback',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const assignee = formatOrcaSessionAddress(SESSION_ID)

  // First task lands in full on Claude and finishes cleanly.
  const task1 = orchestration.tasks.createTask({ runId: run.id, spec: 'first task' })
  const d1 = orchestration.dispatches.createDispatchContext({
    taskId: task1.id,
    assigneeHandle: assignee,
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  let op1 = ''
  await sendStructuredWorkerPreamble({
    host: chat.host,
    sessionId: SESSION_ID,
    dispatchId: d1.id,
    preamble: (operationId, fence) => {
      op1 = operationId
      return chooseSessionDispatchPreamble({
        db: orchestration,
        host: chat.host,
        dispatchId: d1.id,
        sessionId: SESSION_ID,
        operationId,
        fence,
        params: {
          taskId: task1.id,
          dispatchId: d1.id,
          taskSpec: 'first task',
          coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
          workerHandle: assignee
        }
      })
    },
    from: { kind: 'agent', senders: [], orchestration: null },
    budgetMs: 250
  })
  await chat.settleAccepted(op1, op1)
  chat.providerEvents().appendItem(
    {
      provider: 'claude',
      sessionId:
        activeProviderContext(chat.store.getRecord(SESSION_ID)!).head?.handle.nativeId ?? THREAD,
      uuid: `turn-${op1}`
    },
    {
      kind: 'turn',
      turnId: `turn-${op1}`,
      state: 'completed',
      outcome: 'success',
      startedAt: HOST_TEST_NOW,
      completedAt: HOST_TEST_NOW + 1,
      userItemId: agentJournalSubmissionKey(op1)
    },
    { turnScope: { kind: 'thread' } }
  )
  chat.providerEvents().publish()
  await chat.providerEvents().written?.()
  orchestration.db
    .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
    .run(d1.id)

  // Stage a switch to Codex on the idle Claude chat before the follow-up is sent.
  await chat.store.updateRecord(SESSION_ID, {
    kind: 'staged-target-selection',
    targetSelection: { agent: 'codex' },
    now: HOST_TEST_NOW + 2
  })

  const task2 = orchestration.tasks.createTask({ runId: run.id, spec: 'second task' })
  const d2 = orchestration.dispatches.createDispatchContext({
    taskId: task2.id,
    assigneeHandle: assignee,
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  orchestration.db
    .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
    .run(d1.id, d2.id)

  let op2 = ''
  await sendStructuredWorkerPreamble({
    host: chat.host,
    sessionId: SESSION_ID,
    dispatchId: d2.id,
    preamble: async (operationId, fence) => {
      op2 = operationId
      const chosen = await chooseSessionDispatchPreamble({
        db: orchestration,
        host: chat.host,
        dispatchId: d2.id,
        sessionId: SESSION_ID,
        operationId,
        fence,
        params: {
          taskId: task2.id,
          dispatchId: d2.id,
          taskSpec: 'second task',
          coordinatorHandle: 'orca_session_id:99999999-2222-4333-8444-555555555555',
          workerHandle: assignee
        }
      })
      expect(chosen.text.split('\n')[0]).toBe(SHORT)
      expect(chosen.fallback).toBeDefined()
      return chosen
    },
    from: { kind: 'agent', senders: [], orchestration: null },
    budgetMs: 250
  })

  const submitted = await chat.submission(op2)
  expect(submitted?.targetSelection?.agent).toBe('codex')
  const history = await chat.host.history({ sessionId: SESSION_ID, direction: 'tail' })
  expect(history.ok).toBe(true)
  const item = history.ok
    ? history.page.items.find((entry) => entry.itemId === agentJournalSubmissionKey(op2))
    : undefined
  const block = item?.body.kind === 'message' ? item.body.blocks[0] : undefined
  expect(block?.type === 'text' ? block.text.split('\n')[0] : '').toBe(FULL)
})

// A stop, idle release or restart changes the chat's record and writes no journal row, so the cursor
// guard sees an unmoved journal. The check inside the admission write is what catches it.
it.each([
  { stillHeld: true, sent: 'SHORT BODY', replaced: 0 },
  { stillHeld: false, sent: 'FULL BODY', replaced: 1 }
])(
  'with the journal unmoved, a chat that still holds the earlier preamble: $stillHeld sends $sent',
  async ({ stillHeld, sent, replaced }) => {
    const chat = await createQueuedMessageTestRig()
    rig = chat
    const replaceReceipt = vi.fn()
    let operationId = ''
    await sendStructuredWorkerPreamble({
      host: chat.host,
      sessionId: SESSION,
      dispatchId: 'ctx_runtime_released',
      preamble: async (operation) => {
        operationId = operation
        return {
          text: 'SHORT BODY',
          fallback: {
            cursor: await chat.journal().reads.cursor(),
            fullText: 'FULL BODY',
            stillHeld: () => stillHeld,
            replaceReceipt
          }
        }
      },
      from: { kind: 'agent', senders: [], orchestration: null },
      budgetMs: 250
    })
    const history = await chat.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(history.ok).toBe(true)
    const item = history.ok
      ? history.page.items.find((entry) => entry.itemId === agentJournalSubmissionKey(operationId))
      : undefined
    const block = item?.body.kind === 'message' ? item.body.blocks[0] : undefined
    expect(block?.type === 'text' ? block.text : '').toBe(sent)
    expect(replaceReceipt).toHaveBeenCalledTimes(replaced)
  }
)
