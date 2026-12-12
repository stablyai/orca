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

const FAILED_PRETERMINAL_DISPATCH_ID = 'ctx_fed_failed_preterminal'
const FAILED_PRETERMINAL_NOW = Date.parse('2026-12-03T00:00:00.000Z')

function projectFailedPreterminalWorker() {
  const durable: FleetDurableWorker = {
    dispatchId: FAILED_PRETERMINAL_DISPATCH_ID,
    taskId: 'task_fed_failed_preterminal',
    runId: 'run_fed_failed_preterminal',
    parentTaskId: null,
    workerState: 'failed',
    dispatchStatus: 'failed',
    workerStage: 'agent_readiness',
    agentTerminalHandle: null,
    paneKey: null,
    worktreeId: null,
    terminalState: null,
    outcome: 'failed',
    resource: null,
    handedOn: null
  }
  const fleet = projectOrchestrationFleet({
    workers: [durable],
    statuses: [],
    now: FAILED_PRETERMINAL_NOW
  })
  return { durable, fleet }
}

describe('federated observations for failed pre-terminal starts', () => {
  it('accepts a live remote observation for a settled failed start', () => {
    const { durable, fleet } = projectFailedPreterminalWorker()
    const modelWait = { since: FAILED_PRETERMINAL_NOW - 1_000 }

    applyFederatedFleetObservations(
      fleet,
      {
        observations: new Map([
          [FAILED_PRETERMINAL_DISPATCH_ID, { status: 'live', exactWorker: true, modelWait }]
        ]),
        errors: [],
        hosts: new Map([[FAILED_PRETERMINAL_DISPATCH_ID, 'env_fed_failed_preterminal']])
      },
      new Map([[FAILED_PRETERMINAL_DISPATCH_ID, durable]]),
      FAILED_PRETERMINAL_NOW
    )

    expect(fleet.workers[0].liveness).toEqual({
      verdict: 'live',
      observedAt: FAILED_PRETERMINAL_NOW,
      source: 'execution_host'
    })
    expect(fleet.workers[0].stage.modelWait).toEqual(modelWait)
    expect(fleet.workers[0].attention).toEqual({
      categories: ['failure'],
      requiresAction: true
    })
  })

  it('keeps unsupervised_settled when the remote host cannot verify the worker', () => {
    const { durable, fleet } = projectFailedPreterminalWorker()
    const durableMap = new Map([[FAILED_PRETERMINAL_DISPATCH_ID, durable]])

    applyFederatedFleetObservations(
      fleet,
      {
        observations: new Map([
          [FAILED_PRETERMINAL_DISPATCH_ID, { status: 'unverifiable', exactWorker: true }]
        ]),
        errors: [],
        hosts: new Map([[FAILED_PRETERMINAL_DISPATCH_ID, 'env_fed_failed_preterminal']])
      },
      durableMap,
      FAILED_PRETERMINAL_NOW
    )

    expect(fleet.workers[0].host).toEqual({ kind: 'remote', id: 'env_fed_failed_preterminal' })
    expect(fleet.workers[0].liveness).toEqual({
      verdict: 'unverifiable',
      reason: 'unsupervised_settled'
    })
    expect(fleet.workers[0].attention).toEqual({ categories: [], requiresAction: false })
    expect(fleet.workers[0].nextAction).toEqual({ kind: 'none', argv: [] })
  })

  it('keeps unsupervised_settled when the remote host is unavailable', () => {
    const { durable, fleet } = projectFailedPreterminalWorker()

    applyFederatedFleetObservations(
      fleet,
      {
        observations: new Map(),
        errors: [
          {
            environmentId: 'env_fed_failed_preterminal',
            name: 'remote',
            code: 'host_unavailable',
            dispatchIds: [FAILED_PRETERMINAL_DISPATCH_ID]
          }
        ],
        hosts: new Map([[FAILED_PRETERMINAL_DISPATCH_ID, 'env_fed_failed_preterminal']])
      },
      new Map([[FAILED_PRETERMINAL_DISPATCH_ID, durable]]),
      FAILED_PRETERMINAL_NOW
    )

    expect(fleet.workers[0].liveness).toEqual({
      verdict: 'unverifiable',
      reason: 'unsupervised_settled'
    })
    expect(fleet.workers[0].attention).toEqual({ categories: [], requiresAction: false })
    expect(fleet.workers[0].nextAction).toEqual({ kind: 'none', argv: [] })
  })
})
