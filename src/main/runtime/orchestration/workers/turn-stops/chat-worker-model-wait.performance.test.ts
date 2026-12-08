import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'

const SESSION = testOrcaSessionId('7a1c3e55-2b8d-4f90-9c16-3d5e8f0a7b42')
const MINUTE = 60_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
})

// #56815: Restoring Dispatch lookups on streaming tool commits adds a read on every chunk.
it('does not look up Dispatch ownership for each streaming tool commit', async () => {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const dispatch = createRootDispatch(
    db,
    db.createTask({ spec: 'work', runId: run.id }).id,
    formatOrcaSessionAddress(SESSION)
  )
  let body: AgentJournalItemBody = {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'make' },
    state: 'running'
  }
  let revision = 0
  const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {}
    }
  }
  const publish = () =>
    feed.onItems?.([
      { itemId: 'tool-1', body, revision: ++revision, observedAt: Date.now(), sequence: revision }
    ])
  const watch = new ChatWorkerModelWait(
    { getDb: () => db, notify: () => {}, isWaitingForMail: () => false },
    journal
  )
  watch.observe(SESSION, 'working')
  const ownershipReads = vi.spyOn(db, 'getActiveDispatchForTerminal')
  for (let chunk = 0; chunk < 100; chunk++) {
    publish()
  }
  expect(ownershipReads).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(
    db.db.prepare('SELECT id FROM messages WHERE to_handle = ?').all(`dispatch:${dispatch.id}`)
  ).toHaveLength(1)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(1)
  ownershipReads.mockClear()
  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(ownershipReads).not.toHaveBeenCalled()
  ownershipReads.mockRestore()

  // The latest revision still lands: the tool's end restarts the stopwatch.
  body = { ...body, state: 'completed' }
  publish()
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(2)
  watch.dispose()
  db.close()
})

// #56815: Reverting stop suppression leaves a quiet tool polling its stopping owner.
it.each(['stopping', 'stop_unknown'])('parks a quiet tool while its owner is %s', async (state) => {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const dispatch = createRootDispatch(
    db,
    db.createTask({ spec: 'work', runId: run.id }).id,
    formatOrcaSessionAddress(SESSION)
  )
  db.db
    .prepare("INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'ready')")
    .run(dispatch.id)
  db.beginWorkerStop(dispatch.id, 'epoch')
  if (state === 'stop_unknown') {
    db.markWorkerStopUnknown(dispatch.id, 'stop unproven')
  }
  let waitingForMail = state === 'stop_unknown'
  const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
  const watch = new ChatWorkerModelWait(
    { getDb: () => db, notify: () => {}, isWaitingForMail: () => waitingForMail },
    {
      observe: (_sessionId, listener) => {
        feed.onItems = listener
        return () => {}
      }
    }
  )
  onTestFinished(() => {
    watch.dispose()
    db.close()
  })
  const publish = (itemId: string, body: AgentJournalItemBody) =>
    feed.onItems?.([{ itemId, body, revision: 1, observedAt: Date.now(), sequence: 1 }])
  const tool: AgentJournalItemBody = {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'make' },
    state: 'running'
  }
  watch.observe(SESSION, 'working')
  publish('tool-1', tool)
  const ownershipReads = vi.spyOn(db, 'getActiveDispatchForTerminal')
  const stopReads = vi.spyOn(db, 'isWorkerStopRequested')
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(ownershipReads).toHaveBeenCalledTimes(1)
  expect(stopReads).toHaveBeenCalledTimes(1)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toEqual([])
  expect(vi.getTimerCount()).toBe(0)

  publish('tool-1', { ...tool, state: 'completed' })
  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(ownershipReads).toHaveBeenCalledTimes(1)
  expect(stopReads).toHaveBeenCalledTimes(1)

  publish('next-turn', { kind: 'turn', turnId: 'next-turn', state: 'running' })
  publish('tool-2', tool)
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(ownershipReads).toHaveBeenCalledTimes(2)
  expect(stopReads).toHaveBeenCalledTimes(2)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toEqual([])

  db.transitionLifecycle({ entity: 'worker', id: dispatch.id, from: state, to: 'ready' })
  waitingForMail = false
  publish('tool-2', tool)
  await vi.advanceTimersByTimeAsync(0)
  expect(
    db.db.prepare('SELECT id FROM messages WHERE to_handle = ?').all(`dispatch:${dispatch.id}`)
  ).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(55 * MINUTE)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation']).map(({ subject }) => subject)).toEqual(
    ['Worker command wait reached its deadline a second time']
  )
})
