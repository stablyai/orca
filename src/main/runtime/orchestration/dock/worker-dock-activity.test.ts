import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { makeStructuredAgentStatusSubject } from '#shared/agent-status/contracts/agent-status-subject'
import { retainProviderFailures } from './worker-dock-provider-failures'
import { readWorkerDock } from './worker-dock-read'
import { workerDockActivitySource } from './worker-dock-activity'
import { subscribeWorkerDock } from './worker-dock-stream'
import { observeWorker } from '../workers/turn-stops/worker-presence-report'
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

it('marks an idle worker unreported only while the host report of its finished turn stands', async () => {
  const run = db.runs.createRun({
    objective: 'Review the release',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab-0:33333333-3333-4333-8333-333333333333'
  })
  const dispatchId = readyStructuredWorker('structworker_done', 'session-done', run.id)
  const status: AgentStatusIpcPayload = {
    paneKey: 'pane_session-done',
    state: 'done',
    prompt: '',
    agentType: 'claude',
    connectionId: null,
    structuredHost: 'owned',
    receivedAt: NOW,
    stateStartedAt: NOW
  }
  sessions.set('structworker_done', {
    status: 'live',
    activity: mintFleetAgentStatusEvidence(status, { kind: 'unresolved', reason: 'pane_not_bound' })
  })
  const seen: [string, boolean][] = []
  const stop = subscribeWorkerDock(
    db,
    party,
    ({ rows }) => seen.push([rows[0].state, rows[0].unreported === true]),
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
  const target = {
    kind: 'local' as const,
    dispatch: db.dispatches.getDispatchContextById(dispatchId)!
  }
  const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
  const rests = (fence: string) =>
    observeWorker(
      db,
      target,
      {
        presence: 'at-rest',
        fence,
        rest: { reason: 'finished', from: 'structworker_done', lastOutput: undefined },
        legacyStopKey: fence
      },
      deps
    )

  rests('turn-1')
  await new Promise((resolve) => setImmediate(resolve))
  observeWorker(db, target, { presence: 'working' }, deps)
  expect(readWorkerDock(db, { party, direction: 'around' }).rows[0].unreported).toBeUndefined()

  // A turn resting on its own open question is a wait, not a missing report.
  db.questions.createQuestion({
    runId: run.id,
    dispatchId,
    askerHandle: 'structworker_done',
    question: 'Ship it?'
  })
  expect(rests('turn-2')).toBe(false)
  expect(
    readWorkerDock(db, { party, direction: 'around', currentOnly: true }).rows[0].unreported
  ).toBeUndefined()
  stop()

  expect(seen[0]).toEqual(['idle', false])
  expect(seen).toContainEqual(['idle', true])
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
