import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { makeStructuredAgentStatusSubject } from '#shared/agent-status/contracts/agent-status-subject'
import { retainProviderFailures } from './worker-dock-provider-failures'
import { readWorkerDock } from './worker-dock-read'
import { workerDockActivitySource } from './worker-dock-activity'
import { subscribeWorkerDock } from './worker-dock-stream'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { FleetSessionObservation } from '#shared/orchestration/fleet/orchestration-fleet-projection'
import { mintFleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type * as SessionWorkerLiveness from '../workers/lifecycle/session-worker-liveness'

// The host's verdict on each structured worker's session, as the session-record store would give it.
const sessions = new Map<string, FleetSessionObservation>()
vi.mock('../workers/lifecycle/session-worker-liveness', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionWorkerLiveness>()
  return {
    ...actual,
    createSessionWorkerLivenessReader:
      () =>
      (worker: { agentTerminalHandle: string | null }): FleetSessionObservation | undefined =>
        worker.agentTerminalHandle ? sessions.get(worker.agentTerminalHandle) : undefined
  }
})

const source = '11111111-1111-4111-8111-111111111111'
const party = `orca_session_id:${source}`
const NOW = 1794657600000
let db: OrchestrationDb
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
  sessions.clear()
  vi.useRealTimers()
})

function readyStructuredWorker(handle: string, sessionId: string, runId: string): string {
  const task = db.tasks.createTask({ runId, spec: 'Tidy the release notes' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'claude' }
  })
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(source, dispatch.id)
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
    .run(dispatch.id)
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ?, process_incarnation = ? WHERE id = ?'
    )
    .run(handle, `pane_${sessionId}`, `structured:${sessionId}`, dispatch.id)
  return dispatch.id
}

const runtime = {
  parts: {
    records: { getTerminalProcessIncarnation: () => null },
    host: {
      readObservedAgentStatusPaneIdentityFn: () => ({ kind: 'unobserved' as const })
    },
    agents: {
      readAgentStatusOfPanes: () => [],
      getAgentStatusTerminalHandleForPaneKey: () => undefined
    }
  }
}

describe('worker dock activity verdict', () => {
  it('says a blocked worker waits on its coordinator only while its question is open', async () => {
    const run = db.runs.createRun({
      objective: 'Review the release',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab-0:33333333-3333-4333-8333-333333333333'
    })
    const dispatchId = readyStructuredWorker('structworker_blocked', 'session-blocked', run.id)
    const paneKey = 'pane_session-blocked'
    const status: AgentStatusIpcPayload = {
      paneKey,
      state: 'blocked',
      prompt: '',
      agentType: 'claude',
      connectionId: null,
      receivedAt: NOW,
      stateStartedAt: NOW
    }
    sessions.set('structworker_blocked', {
      status: 'live',
      activity: mintFleetAgentStatusEvidence(status, {
        kind: 'unresolved',
        reason: 'pane_not_bound'
      })
    })
    const states: string[] = []
    const stop = subscribeWorkerDock(
      db,
      party,
      (snapshot) => states.push(snapshot.rows.map((row) => row.state).join()),
      workerDockActivitySource(db, party, {
        parts: {
          ...runtime.parts,
          host: { ...runtime.parts.host, subscribeAgentStatusRowChanges: () => () => {} },
          agents: { ...runtime.parts.agents, readAgentStatusOfPanes: () => [status] }
        }
      }),
      true,
      true
    )
    const { question } = db.questions.createQuestion({
      runId: run.id,
      dispatchId,
      askerHandle: 'structworker_blocked',
      question: 'Ship it?'
    })
    await Promise.resolve()
    db.questions.answerQuestion({
      messageId: question.message_id,
      runId: run.id,
      body: 'Yes',
      consumerGeneration: run.consumer_generation
    })
    await Promise.resolve()
    stop()

    expect(states).toEqual(['coordinator', 'waiting', 'coordinator'])
  })
})

it('keeps both failure reasons when a provider settles two agents in one update', () => {
  const parent = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', wslDistro: null, workspaceId: '/w', workspaceKind: 'folder' },
    source
  )
  retainProviderFailures(
    db,
    source,
    ['Build failed', 'Tests failed'].map((lastMessage, index) => ({
      providerId: `thread-${index}`,
      child: {
        childWorkId: `child-${index}`,
        parent,
        provider: 'codex',
        kind: 'agent',
        state: 'done',
        membership: 'settled',
        outcome: 'failed',
        lastMessage,
        firstObservedAt: NOW - 1000,
        observedAt: NOW,
        settledAt: NOW,
        stoppable: false,
        invocation: { invocationId: `run-${index}`, generation: 1 },
        provenance: { source: 'structured-session', producerId: 'host' },
        revision: 1
      }
    }))
  )

  const { rows } = readWorkerDock(db, { party, direction: 'around' })
  expect(rows.map((row) => row.reason).sort()).toEqual(['Build failed', 'Tests failed'])
})
