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
import type { ChatModelWaitJournal } from './chat-model-wait-journal'
import { ChatWorkerModelWait } from './chat-worker-model-wait'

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
    },
    head: async () => null,
    latestTurn: async () => null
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

// Review: every quiet round of every stalled chat worker read the journal again, and a restart
// fence scanned the Run's mail. A told quiet now reads nothing more, and the fence is the mail id.
it('reads the journal head once per quiet stretch, however many rounds it stays quiet', async () => {
  for (const rounds of [10, 100]) {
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
    let headReads = 0
    const journal: ChatModelWaitJournal = {
      observe: () => () => {},
      item: async () => null,
      head: async () => {
        headReads += 1
        return { epoch: 'epoch-1', sequence: 7 }
      },
      latestTurn: async () => null
    }
    const watch = new ChatWorkerModelWait(
      { getDb: () => db, notify: () => {}, isWaitingForMail: () => false },
      journal
    )
    watch.observe(SESSION, 'working')
    for (let round = 0; round < rounds; round++) {
      await vi.advanceTimersByTimeAsync(10 * MINUTE)
    }
    expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(1)
    expect(headReads).toBe(1)
    watch.dispose()
    db.close()
  }
})

// Review: a notice waiting on a slow item read armed its recheck and another timer, which kept
// re-arming: timers grew with every such wait. A watch keeps one timer.
it('keeps one timer per watch through notices that wait on a slow read', async () => {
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
  const answers: (() => void)[] = []
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {}
    },
    item: (_sessionId, itemId) =>
      new Promise((resolve) => {
        const body = { kind: 'message', role: 'assistant', blocks: [] }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only these fields.
        answers.push(() =>
          resolve({ itemId, body, sequence: 1 } as unknown as AgentJournalRenderItem)
        )
      }),
    head: async () => ({ epoch: 'epoch-1', sequence: 7 }),
    latestTurn: async () => null
  }
  const watch = new ChatWorkerModelWait(
    { getDb: () => db, notify: () => {}, isWaitingForMail: () => false },
    journal
  )
  watch.observe(SESSION, 'working')
  for (const episode of [1, 2, 3]) {
    // Output commits just before the mark, and its read answers only after the notice waited.
    await vi.advanceTimersByTimeAsync(9 * MINUTE + 59_000)
    feed.onItems?.([`reply-${episode}`])
    await vi.advanceTimersByTimeAsync(20_000)
    answers.shift()?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
  }
  watch.dispose()
  expect(vi.getTimerCount()).toBe(0)
  db.close()
})
