import { afterEach, beforeEach, expect, it } from 'vitest'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationDb } from '../db/orchestration-db'
import type { OrchestrationEnvironmentTransport } from './environment-transport'
import type { FederationRuntime } from './federation-runtime'
import { RuntimeOrchestrationFederation } from './runtime-orchestration-federation'

let db: OrchestrationDb
let federation: RuntimeOrchestrationFederation

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  federation.stopRelay()
  db.close()
})

function startWorkerOn(environmentId: string): string {
  const run = db.runs.createRun({
    objective: 'o',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'work' })
  return db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 50,
    taskId: task.id,
    startOptions: { agent: 'codex' },
    federation: {
      environmentId,
      environmentName: environmentId,
      peerFingerprint: `fp_${environmentId}`,
      protocolVersion: 1
    }
  }).dispatch.id
}

it('drops only the removed server’s in-flight sync, not another server’s acknowledgment', async () => {
  const removed = startWorkerOn('env_removed')
  const kept = startWorkerOn('env_kept')
  const answerAcks = Promise.withResolvers<void>()
  const acksInFlight = Promise.withResolvers<void>()
  const removalListeners = new Set<(environmentId: string) => void>()
  let acks = 0
  const answer = async (selector: string, method: string, params: unknown): Promise<unknown> => {
    if (method === 'status.get') {
      return { capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] }
    }
    if (method === 'orchestration.federationPull') {
      return {
        runtimeEpoch: `epoch_${selector}`,
        items: [
          {
            dispatch_id: selector === 'env_removed' ? removed : kept,
            direction: 'to_home',
            sequence: 1,
            message_id: `msg_${selector}`,
            kind: 'status',
            payload: JSON.stringify({ subject: 's', body: 'b', type: 'status' })
          }
        ]
      }
    }
    if (method === 'orchestration.federationAck') {
      acks += 1
      if (acks === 2) {
        acksInFlight.resolve()
      }
      await answerAcks.promise
      return { acknowledgedThrough: 1 }
    }
    throw new Error(`Unexpected ${method} ${JSON.stringify(params)}`)
  }
  const transport: OrchestrationEnvironmentTransport = {
    resolve: (environmentId) => ({
      environmentId,
      name: environmentId,
      peerFingerprint: `fp_${environmentId}`,
      pairingRevision: 1
    }),
    onEnvironmentRemoved: (listener) => {
      removalListeners.add(listener)
      return () => removalListeners.delete(listener)
    },
    call: async (selector, method, params) => ({
      id: method,
      ok: true,
      result: await answer(selector, method, params),
      _meta: { runtimeId: `rt_${selector}` }
    })
  }
  const runtime: FederationRuntime = {
    parts: {
      orchestration: {
        getOrchestrationDb: () => db,
        syncOrchestrationFederatedDispatch: async (id) => {
          await federation.syncDispatch(id)
        },
        resolveOrchestrationWorkerServer: (selector) => federation.resolveWorkerServer(selector),
        callOrchestrationWorkerServer: (
          ...args: Parameters<RuntimeOrchestrationFederation['callWorkerServer']>
        ) => federation.callWorkerServer(...args)
      },
      mail: { notifyMessageArrived: () => {} }
    }
  }
  federation = new RuntimeOrchestrationFederation(runtime, transport)

  const syncs = Promise.all([federation.syncDispatch(removed), federation.syncDispatch(kept)])
  await acksInFlight.promise
  removalListeners.forEach((listener) => listener('env_removed'))
  answerAcks.resolve()
  await syncs

  expect(db.federatedDispatches.getFederatedDispatch(kept)).toMatchObject({
    to_home_acknowledged_sequence: 1,
    remote_runtime_epoch: 'epoch_env_kept'
  })
  expect(db.federatedDispatches.getFederatedDispatch(removed)).toMatchObject({
    to_home_acknowledged_sequence: 0,
    remote_runtime_epoch: null
  })
})
