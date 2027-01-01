import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'
import { readWorkerModelWaitStall } from './worker-model-wait-stalls'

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
  const run = db.runs.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  let onItems: Parameters<ChatModelWaitJournal['observe']>[1] | undefined
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      onItems = listener
      return () => {
        onItems = undefined
      }
    }
  }
  let sequence = 0
  const write = (
    itemId: string,
    body: AgentJournalItemBody,
    producer: Pick<AgentJournalRenderItem, 'agentId' | 'turnScope'> = {}
  ) => {
    const item: AgentJournalRenderItem = {
      itemId,
      body,
      revision: ++sequence,
      sequence,
      observedAt: Date.now(),
      ...producer
    }
    onItems?.([item])
  }
  const watch = new ChatWorkerModelWait(
    {
      getDb: () => db,
      notify: () => {},
      isWaitingForMail: () => false,
      isWaitingForQuestion: () => false
    },
    journal,
    undefined,
    Date.now
  )
  const taskId = db.tasks.createTask({ spec: 'work', runId: run.id }).id
  const dispatchId = createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION)).id
  onTestFinished(() => {
    watch.dispose()
    db.close()
  })
  watch.observe(SESSION, 'working')
  return { dispatchId, write }
}

it('ends the stall when a child agent’s tool starts, so a move queued for it leaves the worker', async () => {
  const { dispatchId, write } = chatWorker()
  await vi.advanceTimersByTimeAsync(11 * MINUTE)
  expect(readWorkerModelWaitStall(dispatchId)).toBeDefined()
  const tool = { kind: 'tool-call', name: 'bash', state: 'running', input: {} } as const
  write('child-tool', tool, {
    agentId: 'child-1',
    turnScope: { kind: 'turn', turnItemId: 'child-turn' }
  })
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
})

it('ends the stall when the provider starts retrying, so a fallback never stops it as hung', async () => {
  const { dispatchId, write } = chatWorker()
  await vi.advanceTimersByTimeAsync(11 * MINUTE)
  expect(readWorkerModelWaitStall(dispatchId)).toBeDefined()
  const retrying = agentSessionFailureFact('providerRetrying')
  write('retry', { kind: 'status', ...agentSessionFailureWords(retrying, { surface: 'row' }) })
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
})
