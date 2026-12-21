import { afterEach, describe, expect, it } from 'vitest'
import {
  projectOrchestrationFleet,
  type FleetDurableWorker
} from '../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { applyFederatedFleetObservations } from './federated-fleet-snapshot'
import {
  clearWorkerModelWaitStall,
  readWorkerModelWaitStall,
  recordWorkerModelWaitStall
} from '../workers/turn-stops/worker-model-wait-stalls'

const DISPATCH_ID = 'ctx_fed_stall_1'

afterEach(() => {
  clearWorkerModelWaitStall(DISPATCH_ID)
})

it('replaces manual release with failure inspection when the home has an automatic deadline', () => {
  const autoReleaseAt = '2026-11-29T19:02:00.000Z'
  const worker: FleetDurableWorker = {
    dispatchId: DISPATCH_ID,
    runId: 'run_fixture',
    taskId: 'task_fixture',
    parentTaskId: null,
    workerState: 'failed',
    workerStage: 'settled',
    dispatchStatus: 'failed',
    worktreeId: null,
    agentTerminalHandle: 'term_fixture',
    paneKey: null,
    terminalState: 'reclaimable',
    resource: {
      id: 'res_fixture',
      ownerDispatchId: DISPATCH_ID,
      worktreeId: null,
      paneKey: null,
      hostScope: null,
      ownershipState: 'owned',
      releaseState: 'not_requested',
      updatedAt: '2026-11-29T19:00:00.000Z'
    }
  }
  const fleet = projectOrchestrationFleet({ workers: [worker], statuses: [] })
  expect(fleet.workers[0].nextAction.kind).toBe('release')

  applyFederatedFleetObservations(
    fleet,
    {
      observations: new Map([[DISPATCH_ID, { status: 'live', exactWorker: true }]]),
      errors: [],
      hosts: new Map([[DISPATCH_ID, 'env_fixture']]),
      homeAutoReleases: new Map([[DISPATCH_ID, autoReleaseAt]])
    },
    new Map([[DISPATCH_ID, worker]])
  )

  expect(fleet.workers[0]).toMatchObject({
    autoReleaseAt,
    resource: { releaseState: 'not_requested' },
    attention: { categories: ['failure'], requiresAction: true },
    nextAction: {
      kind: 'inspect',
      argv: ['orchestration', 'dispatch-show', '--task', 'task_fixture']
    }
  })
})

describe('paired-host federated modelWait projection', () => {
  it('carries execution-host modelWait into the home fleet projection and clears it on exit or recovery', () => {
    const since = Date.parse('2026-11-29T19:00:00.000Z')
    const dispose = recordWorkerModelWaitStall(DISPATCH_ID, { since, toolReturnedAt: since })

    const durable: FleetDurableWorker = {
      dispatchId: DISPATCH_ID,
      runId: 'run_fed_1',
      taskId: 'task_fed_1',
      parentTaskId: null,
      workerState: 'ready',
      workerStage: 'input_accepted',
      dispatchStatus: 'dispatched',
      outcome: 'in_progress',
      worktreeId: 'wt_fed_1',
      agentTerminalHandle: 'term_fed_1',
      paneKey: null,
      terminalState: null,
      resource: null,
      handedOn: null
    }
    const fleet = projectOrchestrationFleet({
      workers: [durable],
      statuses: [],
      now: since + 12 * 60_000
    })
    const durableMap = new Map([[DISPATCH_ID, durable]])

    // Live execution-host observation carries the recorded stall to the home projection.
    const modelWait = readWorkerModelWaitStall(DISPATCH_ID)
    expect(modelWait).toEqual({ since, toolReturnedAt: since })
    applyFederatedFleetObservations(
      fleet,
      {
        observations: new Map([[DISPATCH_ID, { status: 'live', exactWorker: true, modelWait }]]),
        errors: [],
        hosts: new Map([[DISPATCH_ID, 'env_remote']])
      },
      durableMap,
      since + 12 * 60_000
    )
    expect(fleet.workers[0].liveness.verdict).toBe('live')
    expect(fleet.workers[0].stage.modelWait).toEqual({ since, toolReturnedAt: since })

    // Once the execution host's stall clears, the next snapshot clears it on home too.
    dispose()
    expect(readWorkerModelWaitStall(DISPATCH_ID)).toBeUndefined()
    applyFederatedFleetObservations(
      fleet,
      {
        observations: new Map([[DISPATCH_ID, { status: 'live', exactWorker: true }]]),
        errors: [],
        hosts: new Map([[DISPATCH_ID, 'env_remote']])
      },
      durableMap,
      since + 13 * 60_000
    )
    expect(fleet.workers[0].stage.modelWait).toBeUndefined()

    // Exited observations never carry a stall even if a payload included one.
    applyFederatedFleetObservations(
      fleet,
      {
        observations: new Map([
          [DISPATCH_ID, { status: 'exited', exactWorker: true, modelWait: { since } }]
        ]),
        errors: [],
        hosts: new Map([[DISPATCH_ID, 'env_remote']])
      },
      durableMap,
      since + 14 * 60_000
    )
    expect(fleet.workers[0].liveness.verdict).toBe('exited')
    expect(fleet.workers[0].stage.modelWait).toBeUndefined()
  })
})
