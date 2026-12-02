import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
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
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {}
    },
    item: async (_sessionId, itemId) => rows.get(itemId) ?? null
  }
  let sequence = 0
  const write = async (itemId: string, body: AgentJournalItemBody) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only these fields.
    rows.set(itemId, {
      itemId,
      body,
      revision: 1,
      sequence: ++sequence,
      observedAt: Date.now()
    } as AgentJournalRenderItem)
    feed.onItems?.([itemId])
    await vi.advanceTimersByTimeAsync(0)
  }
  const watch = () =>
    new ChatWorkerModelWait(
      { getDb: () => db, notify: () => {}, isWaitingForMail: () => false },
      journal
    )
  const remove = (...ids: string[]) => {
    for (const id of ids) {
      rows.delete(id)
    }
    feed.onItems?.([], new Set(ids))
  }
  return { db, run, write, watch, remove }
}

function openDispatch(db: OrchestrationDb, runId: string): string {
  const taskId = db.createTask({ spec: 'work', runId }).id
  return createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION)).id
}

const toolCall = (state: 'running' | 'completed'): AgentJournalItemBody => ({
  kind: 'tool-call',
  name: 'Bash',
  input: { command: 'make' },
  state
})

it('shows the stall in worker status only while the silence lasts', async () => {
  const worker = chatWorker()
  const dispatchId = openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('tool-1', toolCall('completed'))
  const since = Date.now()
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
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
  watch.dispose()
  worker.db.close()
})

it('wakes the coordinator once after a running tool is quiet for fifteen minutes', async () => {
  const worker = chatWorker()
  const dispatchId = openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('tool-1', toolCall('running'))

  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  expect(worker.db.getUnreadRunMailbox(worker.run.id, 100, ['escalation'])).toEqual([])
  await vi.advanceTimersByTimeAsync(MINUTE)
  const mail = worker.db.getUnreadRunMailbox(worker.run.id, 100, ['escalation'])
  expect(mail).toHaveLength(1)
  expect(mail[0]?.body).toContain('no tool output on Bash')
  expect(JSON.parse(mail[0]?.payload ?? '{}')).toMatchObject({
    dispatchId,
    modelWait: 'tool-quiet'
  })

  await vi.advanceTimersByTimeAsync(15 * MINUTE)
  expect(worker.db.getUnreadRunMailbox(worker.run.id, 100, ['escalation'])).toHaveLength(1)
  await worker.write('tool-1', toolCall('running'))
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
  watch.dispose()
  worker.db.close()
})

it('does not count a host sleep as a running tool’s quiet time', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('tool-1', toolCall('running'))
  await vi.advanceTimersByTimeAsync(MINUTE)
  publishSystemSuspend()
  vi.setSystemTime(Date.now() + 8 * 60 * MINUTE)
  publishSystemResume()
  const mail = () => worker.db.getUnreadRunMailbox(worker.run.id, 100, ['escalation'])
  await vi.advanceTimersByTimeAsync(14 * MINUTE)
  expect(mail()).toEqual([])
  await vi.advanceTimersByTimeAsync(16 * MINUTE)
  expect(mail()).toHaveLength(1)
  watch.dispose()
  worker.db.close()
})

const approval = (state: 'pending' | 'resolved'): AgentJournalItemBody =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only kind and resolution.
  ({
    kind: 'approval',
    title: 'Run command',
    detail: null,
    options: [],
    resolution: { state, selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }) as AgentJournalItemBody

it('returns to model waiting after the journal removes the pending approval and running tool', async () => {
  const worker = chatWorker()
  const dispatchId = openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('tool-1', toolCall('running'))
  await worker.write('approval-1', approval('pending'))
  await vi.advanceTimersByTimeAsync(16 * MINUTE)
  const mail = () => worker.db.getUnreadRunMailbox(worker.run.id, 100, ['escalation'])
  expect(mail()).toEqual([])

  worker.remove('approval-1', 'tool-1')
  const removedAt = Date.now()
  await vi.advanceTimersByTimeAsync(20 * MINUTE)
  expect(readWorkerModelWaitStall(dispatchId)).toEqual({ since: removedAt })
  expect(mail()).toHaveLength(1)
  expect(JSON.parse(mail()[0]?.payload ?? '{}')).toMatchObject({ modelWait: 'waiting' })
  watch.dispose()
  worker.db.close()
})

it('does not count a sleep spent waiting on an approval as a running tool’s quiet time', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('tool-1', toolCall('running'))
  await vi.advanceTimersByTimeAsync(MINUTE)
  await worker.write('approval-1', approval('pending'))
  watch.observe(SESSION, 'attention')
  publishSystemSuspend()
  vi.setSystemTime(Date.now() + 8 * 60 * MINUTE)
  publishSystemResume()
  const mail = () => worker.db.getUnreadRunMailbox(worker.run.id, 100, ['escalation'])
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  await worker.write('approval-1', approval('resolved'))
  // The paused rearm runs again here, eleven awake minutes into the tool's quiet stretch.
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(mail()).toEqual([])
  watch.dispose()
  worker.db.close()
})

it('shows a reported quiet tool again after unrelated activity cleared it, without new mail', async () => {
  const worker = chatWorker()
  const dispatchId = openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('tool-1', toolCall('running'))
  await vi.advanceTimersByTimeAsync(16 * MINUTE)
  expect(readWorkerModelWaitStall(dispatchId)).toBeDefined()
  await worker.write('message-1', { kind: 'message', role: 'assistant', blocks: [] })
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(16 * MINUTE)
  expect(readWorkerModelWaitStall(dispatchId)).toBeDefined()
  expect(worker.db.getUnreadRunMailbox(worker.run.id, 100, ['escalation'])).toHaveLength(1)
  watch.dispose()
  worker.db.close()
})
