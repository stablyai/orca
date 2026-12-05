import { expect, it, vi } from 'vitest'
import type { FleetDurableWorker } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { projectOrchestrationFleetWorker } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-worker-projection'
import type { ExternalConversationLink } from '../../../../../../shared/connectors/external-conversation-link'
import { conversationWorkerActivities } from '../../../../../external-conversations/external-conversation-workers'
import type * as SessionWorkersMethod from './session-workers-method'

const NOW = Date.parse('2026-12-05T18:00:00.000Z')
const SESSION = 'session-linked-chat'

const durable: FleetDurableWorker = {
  dispatchId: 'ctx_asleep_1',
  runId: 'run_asleep_1',
  taskId: 'task_asleep_1',
  parentTaskId: null,
  workerState: 'ready',
  workerStage: 'input_accepted',
  dispatchStatus: 'dispatched',
  outcome: 'in_progress',
  worktreeId: 'wt_asleep_1',
  agentTerminalHandle: 'structworker_asleep_1',
  paneKey: null,
  terminalState: null,
  resource: null,
  handedOn: null
}

// The worker the session workers read finds: asleep, with no status report.
const asleep = projectOrchestrationFleetWorker(durable, undefined, NOW, { status: 'asleep' })

vi.mock('../../../../orchestration/db/reader-worker/orchestration-reader-client', () => ({
  orchestrationReader: () => ({
    read: async () => ({
      candidates: [{ sessionId: SESSION, row: durable, attention: {} }],
      federated: [],
      chatParties: []
    })
  })
}))
vi.mock('../../../../orchestration/addressing/session-party-reader', () => ({
  prefetchedSessionParties: () => undefined
}))
vi.mock('./session-workers-method', async (importOriginal) => ({
  ...(await importOriginal<typeof SessionWorkersMethod>()),
  readDispatchFleetEvidence: () => ({ statuses: [], chatStatusRows: new Map() }),
  projectDispatchFleet: async () => ({
    fleet: { workers: [asleep], durable: new Map([[durable.dispatchId, durable]]) },
    chatStatusRows: new Map(),
    statuses: []
  }),
  withStructuredLiveness: async () => asleep
}))
vi.mock('../../../../orchestration/db/worker-terminal/worker-terminal-attention-query', () => ({
  projectWorkerAttentionInput: () => undefined
}))

const { readConnectorWorkerActivity } = await import('./connector-worker-activity')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the activity read uses only the link's session id and its bot.
const link = { sessionId: SESSION, bot: null } as unknown as ExternalConversationLink

it('tells a linked conversation its sleeping worker is idle, not that it still works', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every read the activity makes of the runtime is mocked above.
  const runtime = { getOrchestrationDb: () => ({}) } as unknown as Parameters<
    typeof readConnectorWorkerActivity
  >[0]
  const facts = await readConnectorWorkerActivity(runtime, [SESSION])
  expect(facts.get(SESSION)).toEqual([
    { state: 'working', activity: 'unknown', pendingQuestion: false, agentAsleep: true }
  ])
  const activity = await conversationWorkerActivities(
    { workers: { read: (ids) => readConnectorWorkerActivity(runtime, ids) } },
    [link]
  )
  expect(activity?.get(SESSION)).toBe('idle')
})
