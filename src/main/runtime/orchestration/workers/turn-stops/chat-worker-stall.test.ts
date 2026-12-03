import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentSessionFailureSentence } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalItemBody,
  AgentJournalProducerLinkage,
  AgentJournalToolCallItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'
import { readWorkerModelWaitStall, workerModelWaitStallCount } from './worker-model-wait-stalls'
import { WORKER_MODEL_WAIT_MS } from './worker-model-wait-report'
import { RuntimeMessageWaiters } from '../../mailbox/runtime-message-waiters'
import {
  deliverQuestionAnswer,
  waitForQuestionAnswer
} from '../../mailbox/questions/question-answer-delivery'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_THREAD } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

const SESSION = testOrcaSessionId('3e9a6c21-4b7d-4f58-8a02-6d1c9e4b7f13')
const MINUTE = 60_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

/** One chat worker on an open Dispatch, with a journal the test writes rows into. */
function chatWorker(useHostJournal = false) {
  const db = new OrchestrationDb(':memory:')
  const waiters = new RuntimeMessageWaiters()
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {
        delete feed.onItems
      }
    }
  }
  let sequence = 0
  const write = (
    itemId: string,
    body: AgentJournalItemBody,
    linkage?: AgentJournalProducerLinkage
  ) =>
    feed.onItems?.([
      { itemId, body, revision: ++sequence, sequence, observedAt: Date.now(), ...linkage }
    ])
  const remove = (...ids: string[]) => feed.onItems?.([], ids)
  const deps = {
    getDb: () => db,
    notify: () => {},
    isWaitingForMail: () => false,
    isWaitingForQuestion: (id: string) => waiters.hasQuestionAnswerWait(id)
  }
  const watch = new ChatWorkerModelWait(deps, useHostJournal ? undefined : journal)
  const dispatchId = openDispatch(db, run.id)
  onTestFinished(() => {
    watch.dispose()
    db.close()
  })
  watch.observe(SESSION, 'working')
  return {
    db,
    run,
    waiters,
    dispatchId,
    write,
    remove,
    watch,
    observing: () => feed.onItems !== undefined,
    mail: () => db.getUnreadRunMailbox(run.id, 100, ['escalation'])
  }
}

function openDispatch(db: OrchestrationDb, runId: string): string {
  const taskId = db.createTask({ spec: 'work', runId }).id
  return createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION)).id
}

const toolCall = (state: 'running' | 'completed'): AgentJournalToolCallItem => ({
  kind: 'tool-call',
  name: 'Bash',
  input: { command: 'make' },
  state
})

const approval: AgentJournalItemBody = {
  kind: 'approval',
  title: 'Run command',
  detail: null,
  options: [{ id: 'allow', label: 'Allow' }],
  resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
}

const output = { head: 'building', byteLength: 8, digest: 'digest', truncated: true }

it('suppresses a quiet tool while ask waits on its question and resumes after the answer', async () => {
  const worker = chatWorker()
  const { db, run, dispatchId, waiters } = worker
  const ask = () =>
    db.createQuestion({
      runId: run.id,
      dispatchId,
      askerHandle: formatOrcaSessionAddress(SESSION),
      question: 'Continue?'
    }).question
  const passive = ask()
  const { message_id: questionId } = ask()
  const runtime = {
    getOrchestrationDb: () => db,
    waitForMessage: waiters.wait.bind(waiters),
    notifyMessageWaiters: waiters.notify.bind(waiters),
    notifyMessageArrived: () => {}
  }
  worker.write('tool', {
    ...toolCall('running'),
    input: { command: 'orca orchestration ask --wait' }
  })
  const answer = waitForQuestionAnswer({
    runtime,
    questionId,
    readQuestion: () => db.getQuestion(questionId),
    closedMessage: 'Question closed',
    timeoutMs: 30 * MINUTE
  })
  await vi.advanceTimersByTimeAsync(15 * MINUTE)
  expect(worker.mail()).toHaveLength(0)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
  expect(vi.getTimerCount()).toBe(2)

  const result = db.answerQuestion({
    messageId: questionId,
    runId: run.id,
    consumerGeneration: run.consumer_generation,
    body: 'Continue.'
  })
  deliverQuestionAnswer(runtime, result.question)
  await expect(answer).resolves.toMatchObject({ answer: 'Continue.' })
  await vi.advanceTimersByTimeAsync(10 * MINUTE - 1)
  expect(worker.mail()).toHaveLength(0)
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(db.getQuestion(passive.message_id)?.status).toBe('pending')
  expect(worker.mail()).toHaveLength(1)
  expect(worker.mail()[0]?.subject).toBe('Worker tool has gone quiet')
  expect(readWorkerModelWaitStall(dispatchId)?.kind).toBe('tool-quiet')
})

it('shows the stall in worker status only while the silence lasts', async () => {
  const worker = chatWorker()
  const { dispatchId, watch } = worker
  worker.write('tool-1', { ...toolCall('running'), name: 'apply_patch' })
  worker.write('tool-1', { kind: 'diff', path: 'app.ts', patch: output })
  const since = Date.now()
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
  expect(vi.getTimerCount()).toBe(1)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  expect(readWorkerModelWaitStall(dispatchId)).toEqual({ since })

  // Output resuming ends the stall at once, before any timer runs.
  worker.write('reply', { kind: 'message', role: 'assistant', blocks: [] })
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()

  // A new silence is a new stall; the turn ending clears it immediately without a read.
  const beforeSecond = workerModelWaitStallCount()
  await vi.advanceTimersByTimeAsync(11 * MINUTE)
  expect(workerModelWaitStallCount()).toBe(beforeSecond + 1)
  expect(readWorkerModelWaitStall(dispatchId)).toBeDefined()
  watch.observe(SESSION, 'idle')
  expect(workerModelWaitStallCount()).toBe(beforeSecond)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
})

it('reports a quiet root tool once until streamed output starts a fresh stretch', async () => {
  const worker = chatWorker()
  worker.write('tool', toolCall('running'))
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  const lastOutputAt = Date.now()
  worker.write('tool', {
    ...toolCall('running'),
    output
  })
  await vi.advanceTimersByTimeAsync(MINUTE)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(14 * MINUTE - 1)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail()).toHaveLength(1)
  expect(worker.mail()[0]?.body).toContain('has shown no tool output from Bash')
  expect(worker.mail()[0]?.body).toContain('for 15 min. It is still running; nothing was stopped.')
  const expected = { since: lastOutputAt, kind: 'tool-quiet', toolName: 'Bash' }
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual(expected)

  worker.write('reply', { kind: 'message', role: 'assistant', blocks: [] })
  worker.write('other-tool', toolCall('running'))
  worker.write('other-tool', { ...toolCall('running'), output })
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual(expected)
  await vi.advanceTimersByTimeAsync(20 * MINUTE)
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual(expected)
  expect(worker.mail()).toHaveLength(1)

  worker.write('other-tool', toolCall('completed'))
  worker.write('tool', toolCall('running'))
  expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(15 * MINUTE)
  expect(worker.mail()).toHaveLength(2)
})

it('counts linked subagent output as activity for the running parent tool', async () => {
  const worker = chatWorker()
  worker.write('root-tool', { ...toolCall('running'), name: 'Agent', callId: 'root' })
  worker.write(
    'child-tool',
    { ...toolCall('running'), name: 'Agent', callId: 'child' },
    {
      agentId: 'first-agent',
      providerParentRef: 'root'
    }
  )
  const reply = { kind: 'message', role: 'assistant', blocks: [] } as const
  const linkage = { agentId: 'nested-agent', providerParentRef: 'child' }
  worker.write('nested-reply', { ...reply, blocks: [] }, linkage)
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  worker.write(
    'nested-reply',
    { ...reply, blocks: [{ type: 'text', text: 'Still working' }] },
    linkage
  )
  await vi.advanceTimersByTimeAsync(15 * MINUTE - 1)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail()[0]?.body).toContain('no tool output from Agent')
})

it('rearms for the remaining quiet time when a person answers', async () => {
  const worker = chatWorker()
  worker.write('tool', toolCall('running'))
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  worker.write('approval', approval)
  await vi.advanceTimersByTimeAsync(6 * MINUTE)
  worker.remove('approval')
  await vi.advanceTimersByTimeAsync(MINUTE - 1)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail()[0]?.body).toContain('for 15 min.')
})

it('drops deleted tool and approval rows', async () => {
  const worker = chatWorker()
  worker.write('tool', toolCall('running'))
  worker.write('approval', approval)
  worker.remove('tool', 'approval')
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(vi.getTimerCount()).toBe(1)
  expect(worker.mail()).toHaveLength(1)
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual({ since: Date.now() - 10 * MINUTE })
})

it.each(['resetTasks', 'resetAll'] as const)('retires the deadline after %s', async (reset) => {
  const worker = chatWorker()
  worker.write('tool', toolCall('running'))
  await vi.advanceTimersByTimeAsync(15 * MINUTE)
  expect(vi.getTimerCount()).toBe(1)
  expect(readWorkerModelWaitStall(worker.dispatchId)?.kind).toBe('tool-quiet')

  worker.db[reset]()
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(vi.getTimerCount()).toBe(0)
  expect(worker.observing()).toBe(false)
  expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()
})

it('tracks a persisted Codex MCP call when the watch attaches after its start', async () => {
  const rig = await createQueuedMessageTestRig({ sessionId: SESSION, restartable: true })
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })
  const session = rig.host.collaboratorsForTests().sessions.get(SESSION)!
  const fence = (await rig.store.getRecord(SESSION))!.lease.runtimeFence
  const turn = await session.journal.appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-1', ordinal: 0 },
    { kind: 'turn', turnId: 'turn-1', state: 'running' },
    { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await session.journal.appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-1', ordinal: 1 },
    { ...toolCall('running'), name: 'mcp__index__search', callId: 'call-1' },
    { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn.itemId } }
  )
  setStructuredAgentSessionHost(rig.host)
  const visit = vi.spyOn(session.journal.reads, 'visitItems')
  const worker = chatWorker(true)
  await visit.mock.results[0]?.value

  await vi.advanceTimersByTimeAsync(15 * MINUTE - 1)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail()[0]?.body).toContain('no tool output from mcp__index__search')
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual({
    kind: 'tool-quiet',
    toolName: 'mcp__index__search',
    since: Date.now() - 15 * MINUTE
  })
})

it('admits no seed read when journal replacement retires a paused watch', async () => {
  const rig = await createQueuedMessageTestRig({ sessionId: SESSION, restartable: true })
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })
  const replacement = await createQueuedMessageTestRig({ sessionId: SESSION, restartable: true })
  onTestFinished(() => replacement.dispose())
  const sessions = rig.host.collaboratorsForTests().sessions
  const session = sessions.get(SESSION)!
  const journal = replacement.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  const fence = (await rig.store.getRecord(SESSION))!.lease.runtimeFence
  const append = (target: typeof journal, ordinal: number, body: AgentJournalItemBody) =>
    target.appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-1', ordinal },
      body,
      { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await append(session.journal, 0, toolCall('running'))
  await append(journal, 0, toolCall('running'))
  setStructuredAgentSessionHost(rig.host)
  const initialSeed = vi.spyOn(session.journal.reads, 'visitItems')
  const schedule = vi.spyOn(globalThis, 'setTimeout')
  const cancel = vi.spyOn(globalThis, 'clearTimeout')
  const watchTimers = () =>
    schedule.mock.calls.flatMap(([, delay], index) => {
      const timer = schedule.mock.results[index]?.value
      return delay === WORKER_MODEL_WAIT_MS &&
        !cancel.mock.calls.some(([cleared]) => cleared === timer)
        ? [timer]
        : []
    })
  try {
    const worker = chatWorker(true)
    await initialSeed.mock.results[0]?.value
    expect(watchTimers()).toHaveLength(1)
    await append(session.journal, 1, approval)
    expect(watchTimers()).toHaveLength(1)

    const seed = vi.spyOn(journal.reads, 'visitItems')
    worker.db.resetTasks()
    sessions.set(SESSION, { ...session, journal })
    await seed.mock.results[0]?.value
    expect(watchTimers()).toHaveLength(0)
    expect(seed).not.toHaveBeenCalled()
  } finally {
    schedule.mockRestore()
    cancel.mockRestore()
    sessions.set(SESSION, session)
  }
})

it('reports the second tool at minute 16 when the first resumes at minute 15.5', async () => {
  const worker = chatWorker()
  worker.write('first', { ...toolCall('running'), name: 'First' })
  await vi.advanceTimersByTimeAsync(MINUTE)
  const since = Date.now()
  worker.write('second', { ...toolCall('running'), name: 'Second' })
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  expect(readWorkerModelWaitStall(worker.dispatchId)?.toolName).toBe('First')
  await vi.advanceTimersByTimeAsync(MINUTE / 2)
  worker.write('first', { ...toolCall('running'), name: 'First', output })
  expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(MINUTE / 2 - 1)
  expect(worker.mail()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail()).toHaveLength(2)
  expect(worker.mail().some(({ body }) => body.includes('no tool output from Second'))).toBe(true)
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual({
    kind: 'tool-quiet',
    toolName: 'Second',
    since
  })
})

it('pauses before reporting another overdue tool when output and approval share a commit', async () => {
  const rig = await createQueuedMessageTestRig({ sessionId: SESSION, restartable: true })
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })
  setStructuredAgentSessionHost(rig.host)
  const { journal } = rig.host.collaboratorsForTests().sessions.get(SESSION)!
  const fence = (await rig.store.getRecord(SESSION))!.lease.runtimeFence
  const item = (ordinal: number, body: AgentJournalItemBody) => ({
    kind: 'item' as const,
    identity: { provider: 'codex' as const, threadId: HOST_TEST_THREAD, turnId: 'turn-1', ordinal },
    options: { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE },
    body,
    reservedBytes: 4096
  })
  const write = (...steps: ReturnType<typeof item>[]) => journal.write({ kind: 'steps', steps })
  const worker = chatWorker(true)
  const first = { ...toolCall('running'), name: 'First' }
  await write(item(0, first))
  await vi.advanceTimersByTimeAsync(MINUTE)
  await write(item(1, { ...toolCall('running'), name: 'Second' }))
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  expect(readWorkerModelWaitStall(worker.dispatchId)?.toolName).toBe('First')
  await vi.advanceTimersByTimeAsync(1.5 * MINUTE)

  await write(item(0, { ...first, output }), item(2, approval))
  await vi.advanceTimersByTimeAsync(20 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()

  await write(
    item(2, {
      ...approval,
      resolution: {
        state: 'resolved',
        selectedOptionId: 'allow',
        resolvedBy: null,
        resolvedAt: Date.now()
      }
    })
  )
  expect(worker.mail()).toHaveLength(2)
  expect(readWorkerModelWaitStall(worker.dispatchId)?.toolName).toBe('Second')
})

it.each(['completes', 'is removed'] as const)(
  'reports the next overdue tool when the first %s',
  async (outcome) => {
    const worker = chatWorker()
    worker.write('first', { ...toolCall('running'), name: 'First' })
    await vi.advanceTimersByTimeAsync(MINUTE)
    const since = Date.now()
    worker.write('second', { ...toolCall('running'), name: 'Second' })
    await vi.advanceTimersByTimeAsync(15 * MINUTE)
    expect(worker.mail()).toHaveLength(1)
    expect(readWorkerModelWaitStall(worker.dispatchId)?.toolName).toBe('First')

    if (outcome === 'completes') {
      worker.write('first', toolCall('completed'))
    } else {
      worker.remove('first')
    }
    expect(worker.mail()).toHaveLength(2)
    expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual({
      kind: 'tool-quiet',
      toolName: 'Second',
      since
    })
  }
)

it('catches transient SQLite faults in watchdog timer and retry report without crashing, then recovers', async () => {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const dispatchId = openDispatch(db, run.id)
  const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {
        delete feed.onItems
      }
    }
  }
  let failGetDb = false
  let failWaitingForQuestion = false
  const watch = new ChatWorkerModelWait(
    {
      getDb: () => {
        if (failGetDb) {
          throw new Error('SQLITE_IOERR')
        }
        return db
      },
      notify: () => {},
      isWaitingForMail: () => false,
      isWaitingForQuestion: () => {
        if (failWaitingForQuestion) {
          throw new Error('question wait lookup failed')
        }
        return false
      }
    },
    journal
  )
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  onTestFinished(() => {
    warn.mockRestore()
    watch.dispose()
    db.close()
  })

  watch.observe(SESSION, 'working')
  // A throwing getDb() during classify() -> report() is caught instead of crashing.
  failGetDb = true
  feed.onItems?.([
    {
      itemId: 'retry-1',
      revision: 1,
      sequence: 1,
      observedAt: Date.now(),
      body: {
        kind: 'status',
        tone: 'warning',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture injects status text to trigger providerRetrying classification.
        text: 'retrying' as AgentSessionFailureSentence,
        failure: { kind: 'providerRetrying' }
      }
    }
  ])
  expect(warn).toHaveBeenCalledWith(
    '[orchestration] chat model-wait report failed',
    SESSION,
    expect.any(Error)
  )

  // A throwing getDb() during elapsed() is caught and re-arms the watchdog timer.
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(warn).toHaveBeenCalledWith(
    '[orchestration] chat model-wait check failed',
    SESSION,
    expect.any(Error)
  )
  expect(vi.getTimerCount()).toBe(1)

  // A throwing isWaitingForQuestion() during elapsed() is also caught and re-arms.
  failGetDb = false
  failWaitingForQuestion = true
  feed.onItems?.([
    {
      itemId: 'tool-1',
      revision: 2,
      sequence: 2,
      observedAt: Date.now(),
      body: toolCall('running')
    }
  ])
  await vi.advanceTimersByTimeAsync(15 * MINUTE)
  expect(vi.getTimerCount()).toBe(1)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(0)

  // Once the transient fault clears, the re-armed watchdog reports the stall normally.
  failWaitingForQuestion = false
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(1)
  expect(readWorkerModelWaitStall(dispatchId)?.kind).toBe('tool-quiet')
})
