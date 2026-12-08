import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalProducerLinkage,
  AgentJournalRenderItem,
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
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'
import { readWorkerModelWaitStall, workerModelWaitStallCount } from './worker-model-wait-stalls'
import { RuntimeMessageWaiters } from '../../mailbox/runtime-message-waiters'
import {
  deliverQuestionAnswer,
  waitForQuestionAnswer
} from '../../mailbox/questions/question-answer-delivery'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_THREAD } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { codexCollabAgentToolCallBody } from '../../../../codex/structured/items/codex-collab-agent-item-translation'
import { createOrchestrationRpcHarness } from '../../../rpc/methods/orchestration/rpc-test-harness'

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
  const feed: {
    onItems?: Parameters<ChatModelWaitJournal['observe']>[1]
    onSeed?: Parameters<ChatModelWaitJournal['observe']>[2]
  } = {}
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener, onSeed) => {
      feed.onItems = listener
      feed.onSeed = onSeed
      return () => {
        delete feed.onItems
        delete feed.onSeed
      }
    }
  }
  let sequence = 0
  const row = (
    itemId: string,
    body: AgentJournalItemBody,
    linkage?: AgentJournalProducerLinkage & Pick<AgentJournalRenderItem, 'turnScope'>
  ): AgentJournalRenderItem => ({
    itemId,
    body,
    revision: ++sequence,
    sequence,
    observedAt: Date.now(),
    ...linkage
  })
  const write = (...args: Parameters<typeof row>) => feed.onItems?.([row(...args)])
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
    commit: (...items: Parameters<typeof row>[]) =>
      feed.onItems?.(items.map((item) => row(...item))),
    remove,
    resetJournal: () => {
      feed.onItems?.(null)
      feed.onSeed?.('ready')
    },
    watch,
    observing: () => feed.onItems !== undefined,
    mail: () => db.getUnreadRunMailbox(run.id, 100, ['escalation']),
    workerMail: () =>
      db.db
        .prepare(
          'SELECT subject, body FROM messages WHERE to_handle = ? AND from_handle = ? ORDER BY rowid'
        )
        .all(`dispatch:${dispatchId}`, BACKGROUND_WAKE_SENDER)
        .map((m) => ({ subject: String(m.subject), body: String(m.body) }))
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

it('keeps a Codex wait quiet while the helper it names is producing output', async () => {
  const worker = chatWorker()
  const wait = codexCollabAgentToolCallBody({
    type: 'collabAgentToolCall',
    id: 'wait',
    tool: 'wait',
    status: 'inProgress',
    receiverThreadIds: ['helper']
  })
  expect(wait).toMatchObject({ name: 'wait_agent', state: 'running' })
  worker.write('wait', wait!)
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  worker.write(
    'helper-output',
    { kind: 'message', role: 'assistant', blocks: [] },
    {
      agentId: 'helper',
      turnScope: { kind: 'turn', turnItemId: 'child-turn' }
    }
  )
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  worker.write(
    'unrelated-output',
    { kind: 'message', role: 'assistant', blocks: [] },
    {
      agentId: 'unrelated-helper'
    }
  )
  await vi.advanceTimersByTimeAsync(45 * MINUTE - 1)
  expect(worker.workerMail()).toHaveLength(0)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.workerMail()[0]?.body).toContain('wait_agent')
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(worker.workerMail()).toHaveLength(2)
  expect(worker.mail()[0]?.subject).toBe('Worker command wait reached its deadline a second time')
  expect(worker.mail()[0]?.body).toContain('wait_agent')
})

it('resumes monitoring when a commit settles both the approval and its turn', async () => {
  const worker = chatWorker()
  const scope = { turnScope: { kind: 'turn', turnItemId: 'turn-a' } } as const
  worker.write('turn-a', { kind: 'turn', turnId: 'a', state: 'running' })
  worker.write('approval', approval, scope)
  worker.commit(
    [
      'approval',
      {
        ...approval,
        resolution: {
          state: 'cancelled',
          selectedOptionId: null,
          resolvedBy: null,
          resolvedAt: null
        }
      },
      scope
    ],
    ['turn-a', { kind: 'turn', turnId: 'a', state: 'completed' }]
  )
  worker.write('turn-b', { kind: 'turn', turnId: 'b', state: 'running' })
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(worker.mail().map(({ subject }) => subject)).toEqual(['Worker has made no progress'])
})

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
    timeoutMs: 90 * MINUTE
  })
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(worker.workerMail()).toHaveLength(0)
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
  await vi.advanceTimersByTimeAsync(5 * MINUTE - 1)
  expect(worker.workerMail()).toHaveLength(0)
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(db.getQuestion(passive.message_id)?.status).toBe('pending')
  expect(worker.workerMail()).toHaveLength(1)
  expect(worker.workerMail()[0]?.body).toContain('reached 55 min')
  expect(worker.mail()).toHaveLength(0)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
})

it('shows the stall in worker status only while the silence lasts', async () => {
  const worker = chatWorker()
  const { dispatchId, watch } = worker
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
  worker.write('tool-1', { ...toolCall('running'), name: 'apply_patch' })
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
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

it('wakes the worker at 55 min without resetting on streamed output, then alerts the lead at the second deadline', async () => {
  const worker = chatWorker()
  worker.write('tool', toolCall('running'))
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  worker.write('tool', {
    ...toolCall('running'),
    output
  })
  await vi.advanceTimersByTimeAsync(41 * MINUTE - 1)
  expect(worker.workerMail()).toHaveLength(0)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.workerMail()).toHaveLength(1)
  expect(worker.workerMail()[0]?.body).toContain('your wait on `make` reached 55 min.')
  expect(worker.workerMail()[0]?.body).toContain('Nothing was stopped.')
  expect(worker.mail()).toHaveLength(0)
  expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()

  await vi.advanceTimersByTimeAsync(55 * MINUTE - 1)
  expect(worker.workerMail()).toHaveLength(1)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.workerMail()).toHaveLength(2)
  expect(worker.mail()).toHaveLength(1)
  expect(worker.mail()[0]?.subject).toBe('Worker command wait reached its deadline a second time')
  expect(worker.mail()[0]?.body).toContain('`make`')

  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(worker.workerMail()).toHaveLength(2)
  expect(worker.mail()).toHaveLength(1)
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
  await vi.advanceTimersByTimeAsync(55 * MINUTE - 1)
  expect(worker.workerMail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.workerMail()[0]?.body).toContain('your wait on `make` reached 55 min.')
  expect(worker.mail()).toHaveLength(0)
})

it('rearms for the remaining quiet time when a person answers', async () => {
  const worker = chatWorker()
  worker.write('tool', toolCall('running'))
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  worker.write('approval', approval)
  await vi.advanceTimersByTimeAsync(6 * MINUTE)
  worker.remove('approval')
  await vi.advanceTimersByTimeAsync(41 * MINUTE - 1)
  expect(worker.workerMail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.workerMail()[0]?.body).toContain('reached 55 min.')
})

it('contains a SQLite dispatch read fault at the command deadline and retries', async () => {
  const worker = chatWorker()
  worker.write('tool', toolCall('running'))
  worker.write('approval', approval)
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  onTestFinished(() => warning.mockRestore())
  worker.db.db.exec('ALTER TABLE dispatch_contexts RENAME TO unavailable_dispatch_contexts')

  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  worker.write('tool', { ...toolCall('running'), output })
  worker.remove('approval')
  await vi.advanceTimersByTimeAsync(55 * MINUTE - 1)
  expect(warning).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(1)
  expect(warning).toHaveBeenCalledWith(
    '[orchestration] chat command deadline failed',
    expect.objectContaining({ message: 'no such table: dispatch_contexts' })
  )
  expect(worker.workerMail()).toHaveLength(0)
  expect(worker.mail()).toHaveLength(0)

  worker.db.db.exec('ALTER TABLE unavailable_dispatch_contexts RENAME TO dispatch_contexts')
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(worker.workerMail()).toHaveLength(1)
  expect(worker.workerMail()[0]?.body).toContain('reached 55 min.')
  expect(worker.db.getDispatchContextById(worker.dispatchId)?.status).toBe('dispatched')
})

it('stops watching a reported tool when the session settles', async () => {
  const worker = chatWorker()
  worker.write('tool', toolCall('running'))
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(worker.workerMail()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(worker.mail().map(({ subject }) => subject)).toEqual([
    'Worker command wait reached its deadline a second time'
  ])
  worker.watch.observe(SESSION, 'idle')
  expect(worker.observing()).toBe(false)
})

it('starts a fresh watchdog after a reported tool’s journal is replaced', async () => {
  const worker = chatWorker()
  worker.write('old', { ...toolCall('running'), name: 'Old tool', input: undefined })
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(worker.workerMail()).toHaveLength(1)

  worker.resetJournal()
  worker.write('new', { ...toolCall('running'), name: 'Current tool', input: undefined })
  await vi.advanceTimersByTimeAsync(55 * MINUTE - 1)
  expect(worker.workerMail()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.workerMail().map(({ body }) => body)).toEqual([
    expect.stringContaining('Old tool'),
    expect.stringContaining('Current tool')
  ])
})

it.each([false, true])(
  'tracks a running Codex MCP call and waits for a fresh turn after a seed fault (%s)',
  async (seedFault) => {
    const rig = await createQueuedMessageTestRig({ sessionId: SESSION, restartable: true })
    onTestFinished(async () => {
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    })
    const session = rig.host.collaboratorsForTests().sessions.get(SESSION)!
    const fence = (await rig.store.getRecord(SESSION))!.lease.runtimeFence
    const turnKey = {
      provider: 'codex',
      threadId: HOST_TEST_THREAD,
      turnId: 'turn-1',
      ordinal: 0
    } as const
    const turnContext = { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    const turn = await session.journal.appendItem(
      turnKey,
      { kind: 'turn', turnId: 'turn-1', state: 'running' },
      turnContext
    )
    const toolKey = {
      provider: 'codex',
      threadId: HOST_TEST_THREAD,
      turnId: 'turn-1',
      ordinal: 1
    } as const
    const tool = {
      ...toolCall('running'),
      name: 'mcp__index__search',
      input: undefined,
      callId: 'call-1'
    }
    const toolContext = {
      fence,
      ownerFence: fence,
      turnScope: { kind: 'turn', turnItemId: turn.itemId }
    } as const
    await session.journal.appendItem(toolKey, tool, toolContext)
    await session.journal.appendItem(
      { provider: 'codex', threadId: 'helper', turnId: 'helper-turn', ordinal: 0 },
      { kind: 'turn', turnId: 'helper-turn', state: 'running' },
      { ...turnContext, agentId: 'helper' }
    )
    setStructuredAgentSessionHost(rig.host)
    const readRunningTurn = session.journal.reads.runningTurn
    const running = vi
      .spyOn(session.journal.reads, 'runningTurn')
      .mockImplementationOnce(async (options) => {
        const result = await readRunningTurn(options)
        await session.journal.appendItem(toolKey, { ...tool, output }, toolContext)
        await session.journal.appendItem(
          turnKey,
          { kind: 'turn', turnId: 'turn-1', state: 'running', providerTurnId: 'provider-turn-1' },
          turnContext
        )
        return result
      })
    const visit = vi.spyOn(session.journal.reads, 'visitItems')
    if (seedFault) {
      visit.mockRejectedValueOnce(new Error('temporary journal read failure'))
    }
    const worker = chatWorker(true)
    await running.mock.results[0]?.value
    const initialSeed = visit.mock.results[0]?.value
    await (seedFault
      ? expect(initialSeed).rejects.toThrow('temporary journal read failure')
      : initialSeed)

    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(worker.mail()).toHaveLength(0)
    if (seedFault) {
      await vi.advanceTimersByTimeAsync(10 * MINUTE)
      expect(worker.mail()).toHaveLength(0)
      expect(visit).toHaveBeenCalledTimes(1)
      const nextTurn = await session.journal.appendItem(
        { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-2', ordinal: 0 },
        { kind: 'turn', turnId: 'turn-2', state: 'running' },
        { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await session.journal.appendItem(
        { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-2', ordinal: 1 },
        { ...toolCall('running'), name: 'mcp__index__search', input: undefined, callId: 'call-2' },
        { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: nextTurn.itemId } }
      )
    }
    await vi.advanceTimersByTimeAsync((seedFault ? 55 : 45) * MINUTE - 1)
    expect(worker.workerMail()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(worker.workerMail()[0]?.body).toContain('mcp__index__search')
    expect(worker.mail()).toHaveLength(0)
    expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()
  }
)

it('ignores replayed tools from a completed turn and stops watching on task reset', async () => {
  const rig = await createQueuedMessageTestRig({ sessionId: SESSION, restartable: true })
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })
  const { journal } = rig.host.collaboratorsForTests().sessions.get(SESSION)!
  const fence = (await rig.store.getRecord(SESSION))!.lease.runtimeFence
  const append = (
    turnId: string,
    ordinal: number,
    body: AgentJournalItemBody,
    turnScope: NonNullable<AgentJournalRenderItem['turnScope']> = AGENT_JOURNAL_THREAD_SCOPE
  ) =>
    journal.appendItem({ provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal }, body, {
      fence,
      ownerFence: fence,
      turnScope
    })
  const history = await append('history', 0, {
    kind: 'turn',
    turnId: 'history',
    state: 'completed'
  })
  await append(
    'history',
    1,
    { ...toolCall('running'), name: 'historical-tool' },
    {
      kind: 'turn',
      turnItemId: history.itemId
    }
  )
  const live = await append('live', 0, { kind: 'turn', turnId: 'live', state: 'running' })
  const harness = createOrchestrationRpcHarness()
  const { db, runtime, ctx, activeRunId } = harness.setup()
  onTestFinished(() => harness.cleanup())
  const runId = activeRunId!
  const dispatchId = openDispatch(db, runId)
  setStructuredAgentSessionHost(rig.host)
  const turning = vi.spyOn(journal.reads, 'runningTurn')
  const visits = vi.spyOn(journal.reads, 'visitItems')
  runtime.onStructuredSessionStatusForMail({ sessionId: SESSION, status: 'working' })
  await turning.mock.results[0]?.value
  await visits.mock.results[0]?.value
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
  await append('live', 1, toolCall('running'), { kind: 'turn', turnItemId: live.itemId })
  await vi.advanceTimersByTimeAsync(55 * MINUTE - 1)
  const workerMail = () =>
    db.db
      .prepare('SELECT body FROM messages WHERE to_handle = ? ORDER BY rowid')
      .all(`dispatch:${dispatchId}`)
      .map((m) => String(m.body))
  expect(workerMail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  await vi.waitFor(() => expect(workerMail()).toEqual([expect.stringContaining('`make`')]))

  await harness.call('orchestration.reset', { tasks: true }, ctx)
  const lookup = vi.spyOn(db, 'getActiveDispatchForTerminal')
  await append('live', 1, toolCall('completed'), { kind: 'turn', turnItemId: live.itemId })
  await vi.advanceTimersByTimeAsync(20 * MINUTE)
  expect(lookup).not.toHaveBeenCalled()
})

it.each([
  ['a small', 1024],
  ['an oversized', 100 * 1024]
])('keeps %s seeded Codex wait quiet while its helper makes progress', async (_size, bytes) => {
  const rig = await createQueuedMessageTestRig({ sessionId: SESSION, restartable: true })
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })
  const journal = rig.journal()
  const fence = rig.store.getRecord(SESSION)!.lease.runtimeFence
  const context = { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  const turn = await journal.appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-1', ordinal: 0 },
    { kind: 'turn', turnId: 'turn-1', state: 'running' },
    context
  )
  const wait = codexCollabAgentToolCallBody({
    type: 'collabAgentToolCall',
    id: 'wait',
    tool: 'wait',
    status: 'inProgress',
    prompt: 'p'.repeat(bytes),
    receiverThreadIds: ['helper']
  })
  expect(wait).toMatchObject({ name: 'wait_agent', state: 'running' })
  expect(Buffer.byteLength(JSON.stringify(wait)) > 98_304).toBe(bytes > 98_304)
  await journal.appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-1', ordinal: 1 },
    wait!,
    { ...context, turnScope: { kind: 'turn', turnItemId: turn.itemId } }
  )
  setStructuredAgentSessionHost(rig.host)
  const visit = vi.spyOn(journal.reads, 'visitItems')
  const read = vi.spyOn(journal.reads, 'item')
  const worker = chatWorker(true)
  await vi.waitFor(() => expect(visit).toHaveBeenCalled())
  await visit.mock.results[0]?.value
  await Promise.all(read.mock.results.map((result) => result.value))

  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  await journal.appendItem(
    { provider: 'codex', threadId: 'helper', turnId: 'helper-turn', ordinal: 1 },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'progress' }] },
    { ...context, agentId: 'helper' }
  )
  await vi.advanceTimersByTimeAsync(55 * MINUTE - 1)
  expect(worker.workerMail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.workerMail()[0]?.body).toContain('wait_agent')
  expect(worker.mail()).toHaveLength(0)
})
