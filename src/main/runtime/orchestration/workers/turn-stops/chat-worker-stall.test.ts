import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalProducerLinkage,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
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
import { publishSystemResume, publishSystemSuspend } from '../../../../power/system-power-lifecycle'

const SESSION = testOrcaSessionId('3e9a6c21-4b7d-4f58-8a02-6d1c9e4b7f13')
const MINUTE = 60_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

/** One chat worker on an open Dispatch, with a journal the test writes rows into. */
function chatWorker() {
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
      return () => {}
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
    journal
  )
  const dispatchId = openDispatch(db, run.id)
  onTestFinished(() => {
    watch.dispose()
    db.close()
  })
  watch.observe(SESSION, 'working')
  return {
    dispatchId,
    write,
    remove,
    holdReads,
    watch,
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
