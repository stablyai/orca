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
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'
import { readWorkerModelWaitStall, workerModelWaitStallCount } from './worker-model-wait-stalls'
import { WORKER_MODEL_WAIT_MS } from './worker-model-wait-report'
import { AWAKE_CLOCK_HEARTBEAT_MS } from '../../../../power/awake-clock'
import { publishSystemResume, publishSystemSuspend } from '../../../../power/system-power-lifecycle'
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
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const rows = new Map<string, AgentJournalRenderItem>()
  const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
  let readGate: Promise<void> | undefined
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {
        delete feed.onItems
      }
    },
    item: async (_sessionId, itemId) => {
      const row = rows.get(itemId)
      await readGate
      return row ?? null
    }
  }
  let sequence = 0
  const write = async (
    itemId: string,
    body: AgentJournalItemBody,
    linkage?: AgentJournalProducerLinkage
  ) => {
    rows.set(itemId, {
      itemId,
      body,
      revision: (rows.get(itemId)?.revision ?? 0) + 1,
      sequence: ++sequence,
      observedAt: Date.now(),
      ...linkage
    })
    feed.onItems?.([itemId])
    await vi.advanceTimersByTimeAsync(0)
  }
  const remove = (...ids: string[]) => {
    for (const id of ids) {
      rows.delete(id)
    }
    feed.onItems?.([], new Set(ids))
  }
  const holdReads = () => {
    const gate = Promise.withResolvers<void>()
    readGate = gate.promise
    return () => {
      readGate = undefined
      gate.resolve()
    }
  }
  const watch = new ChatWorkerModelWait(
    { getDb: () => db, notify: () => {}, isWaitingForMail: () => false },
    useHostJournal ? undefined : journal
  )
  const dispatchId = openDispatch(db, run.id)
  onTestFinished(() => {
    watch.dispose()
    db.close()
  })
  watch.observe(SESSION, 'working')
  return {
    db,
    dispatchId,
    write,
    remove,
    holdReads,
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

it('shows the stall in worker status only while the silence lasts', async () => {
  const worker = chatWorker()
  const { dispatchId, watch } = worker
  await worker.write('tool-1', { ...toolCall('running'), name: 'apply_patch' })
  await worker.write('tool-1', { kind: 'diff', path: 'app.ts', patch: output })
  const since = Date.now()
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
  expect(vi.getTimerCount()).toBe(1)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  expect(readWorkerModelWaitStall(dispatchId)).toEqual({ since })

  // Output resuming ends the stall at once, before any timer runs.
  await worker.write('reply', { kind: 'message', role: 'assistant', blocks: [] })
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
  await worker.write('tool', toolCall('running'))
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  const lastOutputAt = Date.now()
  const release = worker.holdReads()
  await worker.write('tool', {
    ...toolCall('running'),
    output
  })
  await vi.advanceTimersByTimeAsync(MINUTE)
  expect(worker.mail()).toHaveLength(0)
  release()
  await vi.advanceTimersByTimeAsync(14 * MINUTE - 1)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail()).toHaveLength(1)
  expect(worker.mail()[0]?.body).toContain('has shown no tool output from Bash')
  expect(worker.mail()[0]?.body).toContain('for 15 min. It is still running; nothing was stopped.')
  const expected = { since: lastOutputAt, kind: 'tool-quiet', toolName: 'Bash' }
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual(expected)

  await worker.write('reply', { kind: 'message', role: 'assistant', blocks: [] })
  await worker.write('other-tool', toolCall('running'))
  await worker.write('other-tool', { ...toolCall('running'), output })
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual(expected)
  await vi.advanceTimersByTimeAsync(20 * MINUTE)
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual(expected)
  expect(worker.mail()).toHaveLength(1)

  await worker.write('other-tool', toolCall('completed'))
  await worker.write('tool', toolCall('running'))
  expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(15 * MINUTE)
  expect(worker.mail()).toHaveLength(2)
})

it('counts linked subagent output as activity for the running parent tool', async () => {
  const worker = chatWorker()
  await worker.write('root-tool', { ...toolCall('running'), name: 'Agent', callId: 'root' })
  await worker.write(
    'child-tool',
    { ...toolCall('running'), name: 'Agent', callId: 'child' },
    {
      agentId: 'first-agent',
      providerParentRef: 'root'
    }
  )
  const reply = { kind: 'message', role: 'assistant', blocks: [] } as const
  const linkage = { agentId: 'nested-agent', providerParentRef: 'child' }
  await worker.write('nested-reply', { ...reply, blocks: [] }, linkage)
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  await worker.write(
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
  await worker.write('tool', toolCall('running'))
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  await worker.write('approval', approval)
  await vi.advanceTimersByTimeAsync(6 * MINUTE)
  worker.remove('approval')
  await vi.advanceTimersByTimeAsync(MINUTE - 1)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail()[0]?.body).toContain('for 15 min.')
})

it('excludes the minute asleep between minutes two and three from tool silence', async () => {
  const worker = chatWorker()
  await worker.write('tool', toolCall('running'))
  const start = Date.now()
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  publishSystemSuspend()
  vi.setSystemTime(start + 3 * MINUTE)
  publishSystemResume()
  await vi.advanceTimersByTimeAsync(13 * MINUTE - 1)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(Date.now() - start).toBe(16 * MINUTE)
  expect(worker.mail()[0]?.body).toContain('for 15 min.')
})

it('releases sleep sampling while a running tool awaits approval and retains sleep evidence', async () => {
  const worker = chatWorker()
  await worker.write('tool', toolCall('running'))
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  expect(vi.getTimerCount()).toBe(2)
  await worker.write('approval', approval)
  expect(vi.getTimerCount()).toBe(1)

  publishSystemSuspend()
  vi.setSystemTime(Date.now() + 30 * MINUTE)
  publishSystemResume()
  await vi.advanceTimersByTimeAsync(8 * MINUTE)
  expect(vi.getTimerCount()).toBe(1)
  expect(worker.mail()).toHaveLength(0)

  await worker.write('approval', {
    ...approval,
    resolution: {
      state: 'resolved',
      selectedOptionId: 'allow',
      resolvedBy: null,
      resolvedAt: Date.now()
    }
  })
  expect(vi.getTimerCount()).toBe(2)
  await vi.advanceTimersByTimeAsync(MINUTE - 1)
  expect(worker.mail()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail()).toHaveLength(1)
  worker.watch.dispose()
  expect(vi.getTimerCount()).toBe(0)
})

it('drops deleted tool and approval rows even when their previous revisions arrive late', async () => {
  const worker = chatWorker()
  await worker.write('tool', toolCall('running'))
  await worker.write('approval', approval)
  const release = worker.holdReads()
  await worker.write('tool', toolCall('running'))
  await worker.write('approval', approval)
  worker.remove('tool', 'approval')
  release()
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(vi.getTimerCount()).toBe(1)
  expect(worker.mail()).toHaveLength(1)
  expect(readWorkerModelWaitStall(worker.dispatchId)).toEqual({ since: Date.now() - 10 * MINUTE })
})

it.each(['resetTasks', 'resetAll'] as const)(
  'retires the deadline and sleep sampler after %s',
  async (reset) => {
    const worker = chatWorker()
    await worker.write('tool', toolCall('running'))
    await vi.advanceTimersByTimeAsync(15 * MINUTE)
    expect(vi.getTimerCount()).toBe(2)
    expect(readWorkerModelWaitStall(worker.dispatchId)?.kind).toBe('tool-quiet')

    worker.db[reset]()
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(vi.getTimerCount()).toBe(0)
    expect(worker.observing()).toBe(false)
    expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()
  }
)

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
  const read = vi.spyOn(rig.host, 'approvalPrompt')
  const schedule = vi.spyOn(globalThis, 'setTimeout')
  const cancel = vi.spyOn(globalThis, 'clearTimeout')
  const watchTimers = () =>
    schedule.mock.calls.flatMap(([, delay], index) => {
      const timer = schedule.mock.results[index]?.value
      return (delay === WORKER_MODEL_WAIT_MS || delay === AWAKE_CLOCK_HEARTBEAT_MS) &&
        !cancel.mock.calls.some(([cleared]) => cleared === timer)
        ? [timer]
        : []
    })
  try {
    const worker = chatWorker(true)
    await initialSeed.mock.results[0]?.value
    expect(watchTimers()).toHaveLength(2)
    await append(session.journal, 1, approval)
    await read.mock.results[0]?.value
    await vi.advanceTimersByTimeAsync(0)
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
  await worker.write('first', { ...toolCall('running'), name: 'First' })
  await vi.advanceTimersByTimeAsync(MINUTE)
  const since = Date.now()
  await worker.write('second', { ...toolCall('running'), name: 'Second' })
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  expect(readWorkerModelWaitStall(worker.dispatchId)?.toolName).toBe('First')
  await vi.advanceTimersByTimeAsync(MINUTE / 2)
  await worker.write('first', { ...toolCall('running'), name: 'First', output })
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

it.each(['completes', 'is removed'] as const)(
  'reports the next overdue tool when the first %s',
  async (outcome) => {
    const worker = chatWorker()
    await worker.write('first', { ...toolCall('running'), name: 'First' })
    await vi.advanceTimersByTimeAsync(MINUTE)
    const since = Date.now()
    await worker.write('second', { ...toolCall('running'), name: 'Second' })
    await vi.advanceTimersByTimeAsync(15 * MINUTE)
    expect(worker.mail()).toHaveLength(1)
    expect(readWorkerModelWaitStall(worker.dispatchId)?.toolName).toBe('First')

    if (outcome === 'completes') {
      await worker.write('first', toolCall('completed'))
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
