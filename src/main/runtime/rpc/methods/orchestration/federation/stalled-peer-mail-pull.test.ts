import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { openRemoteRunLink } from '../../../../orchestration/db/remote-owned/remote-run-links'
import { reserveRemotePlacement } from '../../../../orchestration/db/remote-owned/remote-placements'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'

vi.mock(
  '../../../../orchestration/federation/relay/federation-relay-scheduler',
  async (original) => ({
    ...(await original<object>()),
    federationRelayRetryDelayMs: () => 0
  })
)

const pairing = 'fingerprint_home'
const paired = {
  environmentId: 'env_s',
  name: 'Build Box',
  peerFingerprint: 'fingerprint_server',
  homePeerFingerprint: pairing
}

afterEach(() => {
  vi.useRealTimers()
})

it('imports a paired worker report although its first lookups, status read and pull never settle', async () => {
  vi.useFakeTimers()
  const harness = createOrchestrationRpcHarness()
  const server = harness.setup(false)
  const dispatcher = new RpcDispatcher({ runtime: server.runtime, methods: ORCHESTRATION_METHODS })
  const pulls = new AbortController()
  const calls = new Map<string, number>()
  // Each first one is stuck before it reaches the socket, where no request timeout applies.
  const firstNeverSettles = async (method: string): Promise<void> => {
    calls.set(method, (calls.get(method) ?? 0) + 1)
    if (calls.get(method) === 1) {
      await new Promise(() => {})
    }
  }
  const runtime = new OrcaRuntimeService(null, undefined, {
    orchestrationEnvironmentTransport: {
      resolve: async () => {
        await firstNeverSettles('resolve')
        return paired
      },
      hasEnvironment: async () => {
        await firstNeverSettles('hasEnvironment')
        return true
      },
      call: async (_selector, method, params) => {
        if (method === 'status.get' || method === 'orchestration.peerMailPull') {
          await firstNeverSettles(method)
        }
        if (method === 'status.get') {
          return {
            id: method,
            ok: true,
            result: server.runtime.getStatus(),
            _meta: { runtimeId: server.runtime.getRuntimeId() }
          }
        }
        return dispatcher.dispatch(
          {
            id: method,
            authToken: 'home',
            method,
            params: method === 'orchestration.peerMailPull' ? { waitMs: 20 } : params,
            orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
          },
          {
            authenticatedCallerFingerprint: pairing,
            pairedDeviceId: 'device_home',
            clientKind: 'runtime',
            signal: pulls.signal
          }
        )
      }
    }
  })
  const home = new OrchestrationDb(':memory:')
  runtime.setOrchestrationDb(home)
  const run = home.createRun({
    objective: 'Build the project',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const link = openRemoteRunLink(home, run.id, paired)
  const peer = server.db.admitPeerRun({
    peerFingerprint: pairing,
    peerRun: { runId: run.id, conversationId: link.conversation_id, label: 'Home' }
  })
  const task = server.db.createTask({ runId: peer.run_id, spec: 'Build' })
  reserveRemotePlacement(home, {
    link,
    taskId: task.id,
    requestKey: 'remote-start',
    create: { spec: 'Build' },
    creator: { kind: 'system' }
  })
  const dispatchId = createRootDispatch(server.db, task.id, 'term_worker').id
  const report = server.db.insertMessage({
    from: 'term_worker',
    to: `run:${peer.run_id}`,
    subject: 'Done',
    body: 'Build finished.',
    type: 'worker_done',
    payload: JSON.stringify({ taskId: task.id, dispatchId, outcome: 'succeeded' }),
    runId: peer.run_id,
    senderDispatchId: dispatchId
  })
  try {
    runtime.ensureOrchestrationPeerMailRelay()
    await vi.waitFor(() => expect(calls.get('resolve')).toBeGreaterThan(0))

    await vi.advanceTimersByTimeAsync(3 * 60_000)

    await vi.waitFor(() => {
      expect(home.getMessageById(report.id)).toMatchObject({ type: 'worker_done' })
      expect(server.db.listPendingFederationRelay(link.conversation_id, 'to_home')).toEqual([])
    })
    // The stalled status read was dropped and read again, not reused by every retry.
    expect(calls.get('status.get')).toBeGreaterThan(1)
    expect(calls.get('hasEnvironment')).toBeGreaterThan(0)
  } finally {
    runtime.stopOrchestrationFederationRelay()
    pulls.abort()
    home.close()
    harness.cleanup()
  }
})
