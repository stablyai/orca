import { describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { SessionWorkersRuntime } from './session-workers-method'

const START = 1_800_000_000_000
const SESSION_ID = 'sess-coord-1'
const WORKER_CHAT_ID = 'sess-worker-chat-1'
const DISPATCH_ID = 'ctx_bgwait01'

vi.mock('../../../../orchestration/db/reader-worker/orchestration-reader-client', () => ({
  orchestrationReader: () => ({
    read: vi.fn(async () => ({
      candidates: [
        {
          sessionId: SESSION_ID,
          row: {
            dispatchId: DISPATCH_ID,
            agentTerminalHandle: `chat:${WORKER_CHAT_ID}`,
            terminalPaneKey: null
          },
          attention: null
        }
      ],
      federated: [],
      chatParties: []
    }))
  })
}))

vi.mock('../../../../orchestration/addressing/session-party-reader', () => ({
  prefetchedSessionParties: () => new Map()
}))

vi.mock('../../../../orchestration/db/worker-terminal/worker-terminal-attention-query', () => ({
  projectWorkerAttentionInput: () => null
}))

vi.mock(
  '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority',
  () => ({
    resolveStructuredWorkerIdentity: () => ({ sessionId: WORKER_CHAT_ID })
  })
)

vi.mock('../structured-workers/orchestration-structured-worker-lifecycle', () => ({
  resolveStructuredWorkerForDispatch: () => null
}))

vi.mock('./session-workers-method', () => ({
  readDispatchFleetEvidence: () => ({}),
  projectDispatchFleet: vi.fn(async () => ({
    fleet: {
      workers: [
        {
          dispatchId: DISPATCH_ID,
          liveness: { verdict: 'live' },
          stage: { activity: 'done', pendingQuestion: false }
        }
      ],
      durable: new Map([
        [
          DISPATCH_ID,
          {
            dispatchId: DISPATCH_ID,
            agentTerminalHandle: `chat:${WORKER_CHAT_ID}`,
            terminalState: null
          }
        ]
      ])
    },
    chatStatusRows: new Map([
      [
        chatPaneKey(WORKER_CHAT_ID),
        {
          state: 'working',
          workingMode: 'monitoring',
          mainAgent: { state: 'done', stateStartedAt: START, outcome: 'success' },
          backgroundCommands: ['pnpm test']
        }
      ]
    ])
  })),
  withStructuredLiveness: vi.fn(async (_runtime, _db, worker) => worker),
  sessionWorkerActivity: () => 'done' as const,
  hasPendingQuestion: () => false
}))

import { readConnectorWorkerActivity } from './connector-worker-activity'

describe('readConnectorWorkerActivity', () => {
  it('populates backgroundWait for a live worker whose chat is monitoring a background command', async () => {
    const stub: Pick<SessionWorkersRuntime, 'getOrchestrationDb'> = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readConnectorWorkerActivity only forwards db to mocked collaborators in this test.
      getOrchestrationDb: () => ({}) as ReturnType<SessionWorkersRuntime['getOrchestrationDb']>
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readConnectorWorkerActivity only calls getOrchestrationDb and forwards runtime to mocked collaborators.
    const bySession = await readConnectorWorkerActivity(stub as SessionWorkersRuntime, [SESSION_ID])
    expect(bySession.get(SESSION_ID)).toEqual([
      {
        state: 'working',
        activity: 'done',
        pendingQuestion: false,
        backgroundWait: { since: START, commands: ['pnpm test'] }
      }
    ])
  })
})
