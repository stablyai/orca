import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

// A tool streaming output can commit on every chunk. Dispatch reads belong to the deadline.
it('does not look up Dispatch ownership for each streaming tool commit', async () => {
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
  ownershipReads.mockRestore()

  await vi.advanceTimersByTimeAsync(15 * MINUTE)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(1)
  const stopReads = vi.spyOn(db, 'isWorkerStopRequested')
  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(stopReads).not.toHaveBeenCalled()
  stopReads.mockRestore()

  // The latest revision still lands: the tool's end restarts the stopwatch.
  body = { ...body, state: 'completed' }
  publish()
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(db.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(2)
  watch.dispose()
  db.close()
})
