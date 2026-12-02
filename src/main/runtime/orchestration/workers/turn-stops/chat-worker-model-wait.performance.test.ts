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

const SESSION = testOrcaSessionId('7a1c3e55-2b8d-4f90-9c16-3d5e8f0a7b42')
const MINUTE = 60_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

// Incident: a chat worker's tool streaming its output commits its row on every chunk, and each
// commit read the row again (#46628 follow-up). Reads per item now coalesce to one in flight.
it('reads a streaming tool row once per read in flight, not once per commit', async () => {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  createRootDispatch(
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
  let reads = 0
  const answers: (() => void)[] = []
  const answerReads = async () => {
    while (answers.length > 0) {
      answers.shift()?.()
      await vi.advanceTimersByTimeAsync(0)
    }
  }
  const feed: { onItems?: (ids: readonly string[] | null) => void } = {}
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {}
    },
    item: (_sessionId, itemId) => {
      reads += 1
      // The test answers each read, so commits pile up while one is in flight.
      return new Promise((resolve) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only these fields.
        answers.push(() => resolve({ itemId, body } as AgentJournalRenderItem))
      })
    }
  }
  const watch = new ChatWorkerModelWait(
    { getDb: () => db, notify: () => {}, isWaitingForMail: () => false },
    journal
  )
  watch.observe(SESSION, 'working')
  for (let chunk = 0; chunk < 100; chunk++) {
    feed.onItems?.(['tool-1'])
  }
  await answerReads()
  expect(reads).toBe(2)

  // The latest revision still lands: the tool's end restarts the stopwatch.
  body = { ...body, state: 'completed' }
  feed.onItems?.(['tool-1'])
  await answerReads()
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(1)
  watch.dispose()
  db.close()
})

// A quiet tool already in mail is not reported again on every quiet period: each attempt reads
// the Dispatch, presence and mailbox for nothing.
it('stops reporting a quiet tool once its stretch is in mail', async () => {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  createRootDispatch(
    db,
    db.createTask({ spec: 'work', runId: run.id }).id,
    formatOrcaSessionAddress(SESSION)
  )
  const feed: { onItems?: (ids: readonly string[] | null) => void } = {}
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {}
    },
    item: async (_sessionId, itemId) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only these fields.
      ({
        itemId,
        body: { kind: 'tool-call', name: 'Bash', input: { command: 'make' }, state: 'running' }
      }) as AgentJournalRenderItem
  }
  let dbReads = 0
  const watch = new ChatWorkerModelWait(
    {
      getDb: () => {
        dbReads += 1
        return db
      },
      notify: () => {},
      isWaitingForMail: () => false
    },
    journal
  )
  watch.observe(SESSION, 'working')
  feed.onItems?.(['tool-1'])
  await vi.advanceTimersByTimeAsync(16 * MINUTE)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(1)
  const afterReport = dbReads
  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(dbReads).toBe(afterReport)
  watch.dispose()
  db.close()
})

// The shared sleep tick runs only while a tool's silence is being timed, not while a chat waits
// on a person.
it('holds no sleep tick for a chat waiting only on an approval', async () => {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  createRootDispatch(
    db,
    db.createTask({ spec: 'work', runId: run.id }).id,
    formatOrcaSessionAddress(SESSION)
  )
  const rows = new Map<string, AgentJournalItemBody>()
  const feed: { onItems?: (ids: readonly string[] | null) => void } = {}
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {}
    },
    item: async (_sessionId, itemId) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only these fields.
      ({ itemId, body: rows.get(itemId) }) as AgentJournalRenderItem
  }
  const watch = new ChatWorkerModelWait(
    { getDb: () => db, notify: () => {}, isWaitingForMail: () => false },
    journal
  )
  const before = vi.getTimerCount()
  watch.observe(SESSION, 'working')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only kind and resolution.
  rows.set('approval-1', {
    kind: 'approval',
    title: 'Run command',
    detail: null,
    options: [],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  } as AgentJournalItemBody)
  feed.onItems?.(['approval-1'])
  watch.observe(SESSION, 'attention')
  await vi.advanceTimersByTimeAsync(0)
  // Only the watch's own timer.
  expect(vi.getTimerCount()).toBe(before + 1)
  rows.set('tool-1', { kind: 'tool-call', name: 'Bash', input: {}, state: 'running' })
  feed.onItems?.(['tool-1'])
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(before + 2)
  watch.dispose()
  expect(vi.getTimerCount()).toBe(before)
  db.close()
})
