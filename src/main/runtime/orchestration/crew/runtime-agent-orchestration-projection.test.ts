import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import '../db/contract-constants'
import '../db/messages/mailbox-routing-page'
import '../db/dispatch-row-writer'
import '../db/attempt-outcome-projection'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentSessionRecordReader } from '../addressing/session-lineage/structured-session-lineage'
import { RuntimeAgentOrchestrationProjection } from './runtime-agent-orchestration-projection'

const PARENT = testOrcaSessionId('ca1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const WORKER = testOrcaSessionId('ce3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
let db: OrchestrationDb

afterEach(() => db.close())

function openChat(open: boolean): AgentSessionRecordReader {
  return {
    getRecord: () => null,
    listRecords: () => [],
    listVisibleSessionIds: () => (open ? [WORKER] : []),
    listBackgroundSessionIds: () => []
  }
}

function projection(records: AgentSessionRecordReader) {
  return new RuntimeAgentOrchestrationProjection({
    getDb: () => db,
    getLeaves: () => [],
    getPtys: () => [],
    getSessionRecords: () => records,
    paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
    issueLeafHandle: () => '',
    issuePtyHandle: () => '',
    makePaneKey: () => '',
    getWorktreeId: () => null,
    getHandleForPaneKey: () => null,
    getPaneKey: () => null,
    getDispatchAuthority: () => null,
    getAgentStatusSnapshot: () => []
  })
}

function seedPastPresentationWindow() {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'worker lineage',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: PARENT
  })
  const task = db.createTask({ runId: run.id, spec: 'Follow-up work' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: formatOrcaSessionAddress(WORKER),
    creator: { kind: 'session', orcaSessionId: PARENT },
    maxDepth: 10
  })
  db.completeDispatch(dispatch.id)
  db.db
    .prepare('UPDATE dispatch_contexts SET completed_at = ? WHERE id = ?')
    .run(new Date(Date.now() - AGENT_STATUS_STALE_AFTER_MS - 60_000).toISOString(), dispatch.id)
}

it('keeps a completed worker nested under its creator while its chat stays open past the window', () => {
  seedPastPresentationWindow()
  const workerPane = chatPaneKey(WORKER)
  const parentPane = chatPaneKey(PARENT)

  expect(projection(openChat(true)).buildByPaneKey()?.[workerPane]?.parentPaneKey).toBe(parentPane)
  expect(projection(openChat(true)).getForPaneKey(workerPane)?.parentPaneKey).toBe(parentPane)
  const background = {
    ...openChat(false),
    listBackgroundSessionIds: () => [WORKER]
  }
  expect(projection(background).buildByPaneKey()?.[workerPane]?.parentPaneKey).toBe(parentPane)
  expect(projection(openChat(false)).buildByPaneKey()).toBeUndefined()
  expect(projection(openChat(false)).getForPaneKey(workerPane)).toBeUndefined()
})
