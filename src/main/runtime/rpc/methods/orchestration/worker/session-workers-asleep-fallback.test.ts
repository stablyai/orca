import { afterEach, expect, it, vi } from 'vitest'
import type { FleetDurableWorker } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import type { FleetAgentStatusEvidence } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import { projectOrchestrationFleetWorker } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-worker-projection'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'

const NOW = Date.parse('2026-12-05T18:00:00.000Z')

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

const waiting: FleetAgentStatusEvidence = {
  binding: { kind: 'unresolved', reason: 'pane_not_bound' },
  clock: { kind: 'observed', at: NOW - 60_000 },
  deliveredAt: NOW - 60_000,
  activity: {
    paneKey: 'chat:session-asleep',
    connectionId: null,
    state: 'waiting',
    agentType: 'codex',
    model: 'gpt-6.1',
    worktreeId: 'wt_asleep_1',
    restoredUnconfirmed: false,
    providerSessionOnly: false
  }
}

// The session reader Fleet uses: with the statuses it was given, this worker is asleep and waiting.
const reader = vi.hoisted(() => ({ statuses: [] as unknown[] }))
vi.mock('../../../../orchestration/workers/lifecycle/session-worker-liveness', () => ({
  createSessionWorkerLivenessReader: (_db: unknown, statuses: unknown[]) => {
    reader.statuses = statuses
    return () =>
      statuses.length > 0 ? { status: 'asleep', activity: statuses[0] } : { status: 'asleep' }
  }
}))
vi.mock('./observation/session-worker-observation', () => ({
  ensureSessionWorkerRecords: async () => {},
  inspectSessionWorker: async () => ({ status: 'exited', agentAsleep: true })
}))

const { withStructuredLiveness } = await import('./session-workers-method')

afterEach(() => vi.useRealTimers())

it('re-projects a worker found asleep after Fleet could not verify it exactly as Fleet would', async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  const unverified = projectOrchestrationFleetWorker(durable, undefined, NOW, {
    status: 'unverifiable',
    detail: 'Records not loaded yet.'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked session reads never touch the database or runtime.
  const db = {} as OrchestrationDb
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inspectSessionWorker is mocked, so the runtime is never read.
  const runtime = {} as Parameters<typeof withStructuredLiveness>[0]
  const fallback = await withStructuredLiveness(runtime, db, unverified, durable, [waiting])

  expect(reader.statuses).toEqual([waiting])
  expect(fallback).toEqual(
    projectOrchestrationFleetWorker(durable, undefined, NOW, {
      status: 'asleep',
      activity: waiting
    })
  )
  expect(fallback.liveness).toMatchObject({ verdict: 'live', agentAsleep: true })
})
