import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { peerCoordinatorCaller } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { startWorker } from '../../runtime/rpc/methods/orchestration/worker/worker-start-method'
import {
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from '../../runtime/rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { getRemoteDispatch } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import type { OrchestrationWorkerServer } from '../../runtime/orchestration/federation/environment-transport'
import { placeWorkerStart } from '../../runtime/orchestration/hosts/host-worker-start-placement'
import { startFleetRun, type FleetRunRequest } from './automation-fleet-start'
import { watchFleetRun } from './automation-fleet-watch'
import { isFleetRunDispatch } from './automation-fleet-dispatches'
import { withFleetPlacement } from './automation-fleet-launcher'
import type { AutomationLaunch } from '../launch/automation-launch'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { createAutomationLaunchGate } from '../launch/automation-launch-gate'

vi.mock('../../runtime/orchestration/hosts/host-worker-start-placement', () => ({
  placeWorkerStart: vi.fn()
}))

afterEach(() => vi.restoreAllMocks())

const SERVERS: Record<string, OrchestrationWorkerServer> = {
  env_pod_1: {
    environmentId: 'env_pod_1',
    name: 'pod-1',
    peerFingerprint: 'fp_pod_1',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  },
  env_pod_2: {
    environmentId: 'env_pod_2',
    name: 'pod-2',
    peerFingerprint: 'fp_pod_2',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  }
}

const REQUEST: FleetRunRequest = {
  automationId: 'auto_nightly',
  runId: 'run_1',
  attempt: 1,
  title: 'Nightly deps sweep',
  prompt: 'Update the lockfile and report what changed.',
  agent: 'codex',
  on: 'pool=k8s',
  repo: 'orca',
  workspaceId: 'repo_orca'
}

type Pair = { home: WorkerReleaseFixture; server: WorkerReleaseFixture; released: string[] }

/** This computer and one fleet host, paired in process: the host runs the start as its own. */
async function withFleet(test: (pair: Pair) => Promise<void>): Promise<void> {
  const home = createWorkerReleaseFixture()
  const server = createWorkerReleaseFixture()
  const released: string[] = []
  let nextHost = 'env_pod_1'
  vi.mocked(placeWorkerStart).mockImplementation(async (_runtime, values) => {
    const on = nextHost
    nextHost = 'env_pod_2'
    // As selector placement answers: the host's ID, placement inputs gone, a hold to release.
    const { weight: _w, profile: _p, ...rest } = values
    return {
      values: { ...rest, on },
      release: () => released.push(on),
      key: `key:${String(values.from)}`,
      explanation: {
        on: String(values.on),
        needs: null,
        chosen: { environmentId: on, name: SERVERS[on]!.name, why: 'fits, least loaded' },
        others: []
      }
    }
  })
  try {
    vi.spyOn(
      home.runtime.parts.orchestration,
      'ensureOrchestrationFederationRelay'
    ).mockImplementation(() => {})
    vi.spyOn(
      home.runtime.parts.orchestration,
      'resolveOrchestrationWorkerServer'
    ).mockImplementation(async (selector) => SERVERS[selector] ?? SERVERS.env_pod_1!)
    vi.spyOn(home.runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockImplementation(
      async (_env, method, payload, _timeout, meta) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'rt_pod',
            capabilities: [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
            ]
          }
        }
        const caller = peerCoordinatorCaller(
          server.db.peerRuns.admitPeerRun({
            peerFingerprint: 'fp_home',
            peerRun: meta!.orchestrationPeerRun!
          })
        )
        // The host makes the run's workspace from the repo it fetched; here it is the fixture's.
        return startWorker(
          WorkerStartParams.parse({
            ...Object(payload),
            worktree: 'id:repo::worktree',
            repo: undefined,
            from: caller.address
          }),
          { runtime: server.runtime, orchestrationCaller: caller }
        )
      }
    )
    await test({ home, server, released })
  } finally {
    home.db.close()
    server.db.close()
  }
}

function settleOnHost(
  home: WorkerReleaseFixture,
  dispatchId: string,
  state: string,
  report: string
) {
  home.db.db
    .prepare('UPDATE remote_dispatches SET worker_state = ?, last_report = ? WHERE dispatch_id = ?')
    .run(state, report, dispatchId)
}

function manualTimer() {
  let tick: (() => void) | null = null
  return {
    after: (run: () => void) => {
      tick = run
      return { cancel: () => (tick = null) }
    },
    tick: () => tick?.()
  }
}

it('starts an automation run on the fleet host placement chose, as the automation', async () => {
  await withFleet(async ({ home, server, released }) => {
    const started = await startFleetRun(home.runtime, REQUEST)

    expect(started).toMatchObject({
      here: false,
      placement: { host: 'pod-1', environmentId: 'env_pod_1', on: 'pool=k8s', attempt: 1 }
    })
    if (started.here) {
      throw new Error('expected a fleet placement')
    }
    // The placement hold is released once the start settled; the Dispatch's needs hold the slot.
    expect(released).toEqual(['env_pod_1'])
    const record = getRemoteDispatch(home.db, started.placement.dispatchId)
    expect(record).toMatchObject({ environment_id: 'env_pod_1', task_id: started.placement.taskId })
    // The host ran it as a worker of the paired coordinator, with the automation's prompt.
    const payload = vi
      .mocked(home.runtime.parts.orchestration.callOrchestrationWorkerServer)
      .mock.calls.findLast(([, method]) => method === 'orchestration.workerStart')?.[2]
    expect(payload).toMatchObject({ spec: REQUEST.prompt, agent: 'codex', repo: 'orca' })
    expect(payload).not.toHaveProperty('accountGrant.token')
    // The host runs the Task under the ID this computer gave it, as a paired Run's worker.
    expect(server.db.tasks.getTask(started.placement.taskId)).toMatchObject({
      spec: REQUEST.prompt,
      status: 'dispatched'
    })
    // Auto-resume leaves it to the run's own retries, also after a restart (read from the Run).
    expect(isFleetRunDispatch(home.db, started.placement.dispatchId)).toBe(true)
  })
})

it('reports a finished worker as the run completing, with its report', async () => {
  await withFleet(async ({ home }) => {
    const started = await startFleetRun(home.runtime, REQUEST)
    if (started.here) {
      throw new Error('expected a fleet placement')
    }
    const timer = manualTimer()
    const outcome = watchFleetRun(
      { runtime: home.runtime, after: timer.after, isLost: () => false },
      started.placement.dispatchId
    )
    settleOnHost(home, started.placement.dispatchId, 'succeeded', 'Bumped 3 packages.')
    timer.tick()
    await expect(outcome).resolves.toEqual({ kind: 'completed', report: 'Bumped 3 packages.' })
  })
})

function automation(retries: number): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launcher reads only these fields.
  return {
    id: REQUEST.automationId,
    name: REQUEST.title,
    prompt: REQUEST.prompt,
    agentId: 'codex',
    workspaceId: REQUEST.workspaceId,
    executionTargetType: 'local',
    runsOn: { on: 'pool=k8s', retries }
  } as Automation
}

async function launchOnFleet(home: WorkerReleaseFixture, retries: number, lostHosts: Set<string>) {
  process.env.ORCA_WORKER_FLEET = '1'
  const inner = vi.fn(async (): Promise<AutomationLaunch> => {
    throw new Error('ran on this computer')
  })
  const launcher = withFleetPlacement(
    inner,
    {
      runtime: home.runtime,
      botOf: () => null,
      start: (request) => startFleetRun(home.runtime, request),
      watch: async (placement) =>
        lostHosts.has(placement.environmentId)
          ? { kind: 'lost' }
          : { kind: 'completed', report: `done on ${placement.host}` }
    },
    () => ({ displayName: 'orca' }),
    () => REQUEST.workspaceId
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launcher reads only the run's id and title.
  const run = { id: REQUEST.runId, title: REQUEST.title } as AutomationRun
  const launch = await launcher({
    automation: automation(retries),
    run,
    target: {},
    gate: createAutomationLaunchGate(() => true)
  })
  delete process.env.ORCA_WORKER_FLEET
  expect(inner).not.toHaveBeenCalled()
  return launch
}

it('places a run again after its worker is lost, while the automation allows retries', async () => {
  await withFleet(async ({ home }) => {
    const launch = await launchOnFleet(home, 1, new Set(['env_pod_1']))
    expect(launch.ranOn).toMatchObject({ host: 'pod-1', attempt: 1 })
    await expect(launch.completion).resolves.toMatchObject({
      status: 'completed',
      outputSnapshot: { content: 'done on pod-2' },
      ranOn: { host: 'pod-2', attempt: 2, lostOn: ['pod-1'] }
    })
  })
})

it('fails the run with why when its worker is lost and no retries are left', async () => {
  await withFleet(async ({ home }) => {
    const launch = await launchOnFleet(home, 0, new Set(['env_pod_1']))
    await expect(launch.completion).resolves.toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'fleetWorkerLost',
      error: 'The fleet worker pod-1 was lost during this run.',
      ranOn: { host: 'pod-1', lostOn: ['pod-1'] }
    })
  })
})
