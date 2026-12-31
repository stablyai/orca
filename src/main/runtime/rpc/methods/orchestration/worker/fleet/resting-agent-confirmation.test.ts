import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import {
  createWorkerReleaseFixture,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

const NOW = Date.parse('2026-12-27T12:00:00Z')
const STALE_AT = NOW - 31 * 60_000

let fixture: WorkerReleaseFixture

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  fixture = createWorkerReleaseFixture()
})

afterEach(() => {
  fixture.db.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function quietWorker(
  activity: Partial<FleetAgentStatusEvidence['activity']>,
  presence: 'live' | 'exited' | 'unverifiable' | null
) {
  const { runtime, startWorker, call } = fixture
  const { dispatchId } = await startWorker()
  const report = (
    at = STALE_AT,
    processIncarnation = workerIncarnation
  ): FleetAgentStatusEvidence => ({
    binding: {
      kind: 'worker',
      dispatchId,
      terminalHandle: 'term_worker',
      paneKey: workerPaneKey,
      processIncarnation
    },
    clock: { kind: 'observed', at },
    deliveredAt: at,
    activity: {
      paneKey: workerPaneKey,
      connectionId: null,
      state: 'done',
      agentType: 'claude',
      model: null,
      worktreeId: null,
      restoredUnconfirmed: false,
      providerSessionOnly: false,
      ...activity
    }
  })
  const snapshot = vi
    .spyOn(runtime.parts.orchestration, 'getOrchestrationFleetAgentStatusSnapshot')
    .mockReturnValue([report()])
  const probe = vi
    .spyOn(runtime.parts.agents, 'checkTerminalAgentPresence')
    .mockResolvedValue(presence)
  return {
    probe,
    snapshot,
    report,
    show: () => call('orchestration.workerShow', { dispatch: dispatchId }),
    list: () => call('orchestration.workerList', { run: fixture.activeRunId })
  }
}

const stale = {
  liveness: { verdict: 'unverifiable', reason: 'stale_status', observedAt: STALE_AT }
}

it('keeps a worker resting past the stale window live while its process runs', async () => {
  const worker = await quietWorker({}, 'live')
  const live = {
    liveness: { verdict: 'live', observedAt: NOW },
    stage: { activity: 'done' },
    evidence: { lastObservedAt: STALE_AT }
  }

  expect(await worker.show()).toMatchObject({ projection: live })
  expect(await worker.list()).toMatchObject({ workers: [{ projection: live }] })
  expect(worker.probe).toHaveBeenCalledTimes(1)

  worker.probe.mockResolvedValue('exited')
  vi.setSystemTime(NOW + 60_001)
  expect(await worker.show()).toMatchObject({ projection: stale })
})

it.each(['exited', 'unverifiable', null] as const)(
  'leaves a finished turn stale when its process reads %s, and asks again only after 60 s',
  async (presence) => {
    const worker = await quietWorker({}, presence)
    expect(await worker.show()).toMatchObject({ projection: stale })
    expect(await worker.list()).toMatchObject({ workers: [{ projection: stale }] })
    expect(worker.probe).toHaveBeenCalledTimes(1)

    worker.probe.mockResolvedValue('live')
    vi.setSystemTime(NOW + 60_001)
    expect(await worker.show()).toMatchObject({ projection: { liveness: { verdict: 'live' } } })
  }
)

it.each([
  { change: 'a newer report', at: STALE_AT + 1, incarnation: workerIncarnation },
  { change: 'a replaced terminal', at: STALE_AT, incarnation: 'pty-worker:replacement' }
])('drops a live answer that arrives after $change', async ({ at, incarnation }) => {
  const worker = await quietWorker({}, 'live')
  worker.probe.mockImplementationOnce(async () => {
    worker.snapshot.mockReturnValue([worker.report(at, incarnation)])
    return 'live'
  })
  expect(await worker.show()).toMatchObject({ projection: stale })

  worker.snapshot.mockReturnValue([worker.report()])
  expect(await worker.show()).toMatchObject({ projection: { liveness: { verdict: 'live' } } })
  expect(worker.probe).toHaveBeenCalledTimes(2)
})

it.each([{ state: 'working' }, { state: 'waiting' }, { state: 'blocked' }] as const)(
  'lets a $state turn go stale although its process runs',
  async (activity) => {
    const worker = await quietWorker(activity, 'live')
    expect(await worker.show()).toMatchObject({ projection: stale })
    expect(await worker.list()).toMatchObject({ workers: [{ projection: stale }] })
  }
)
