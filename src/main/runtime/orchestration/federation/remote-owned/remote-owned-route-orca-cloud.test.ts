// Orca Cloud: a worker on an Orca Cloud workspace runs its server prep (wake, sign-in check) first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type {
  RuntimeOrchestrationEnvelope,
  RuntimeRpcResponse
} from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RemoteRuntimeClientError } from '../../../../../shared/remote-runtime/remote-runtime-client-error'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import type { RpcResponse } from '../../../rpc/core'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { OrchestrationDb } from '../../db/orchestration-db'
import type {
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from '../environment-transport'
import { setCloudWorkerServerPrep } from '../../../../cloud-workspaces/cloud-worker-server-prep'
import { OrchestrationError } from '../../orchestration-error'

const COORDINATOR_PANE = 'tab_coord:11111111-1111-4111-8111-111111111111'
const OTHER_PANE = 'tab_other:22222222-2222-4222-8222-222222222222'
const REQUEST = '6f1c2f1e-3a7b-4d55-9c1e-0a1b2c3d4e5f'

const sendingConnection = {
  endpoint: 'ws://127.0.0.1:1',
  hostPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  credential: { kind: 'token' as const, deviceToken: 'test-home-token' }
}

type Sent = {
  method: string
  params: Record<string, unknown>
  envelope?: RuntimeOrchestrationEnvelope
}
type Answer = { result: unknown } | { error: string; data?: unknown } | 'unreachable'

const unreachable = (pairingStage: 'connect' | 'runtime') =>
  new RemoteRuntimeClientError(
    'remote_runtime_unavailable',
    'Could not connect to the remote Orca runtime.',
    { pairingStage }
  )

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? { ...value } : {}
}

describe('commands about a worker on an Orca Cloud workspace', () => {
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let dispatcher: RpcDispatcher
  let sent: Sent[]
  let answers: Record<string, Answer[]>
  let capabilities: string[]
  let statusAnswers: ('unreachable' | undefined)[]
  let dialFailure: Error | undefined
  let whileSending: () => Promise<void>
  let pulls: unknown[][]
  let sequence = 0
  const DEV_B: OrchestrationWorkerServer = {
    environmentId: 'env_b',
    name: 'devB',
    peerFingerprint: 'Zmh6rfhivXdsj8GLjp-OIAiXFIVu4jOzkCpZHQ1fKSU',
    homePeerFingerprint: 'd9b49845ccf7825b16d8a6026f24f283a700ec94ad6e750e0ff344db365934a0',
    pairingRevision: 1
  }
  let server = DEV_B

  const transport = (): OrchestrationEnvironmentTransport => ({
    resolve: () => server,
    hasEnvironment: () => true,
    call: async (_selector, method, params, _timeoutMs, envelope, _revision, send) => {
      const ok = (result: unknown): RuntimeRpcResponse<unknown> => ({
        id: method,
        ok: true,
        result,
        _meta: { runtimeId: 'runtime_b' }
      })
      if (method === 'status.get') {
        return statusAnswers.shift() === 'unreachable'
          ? {
              id: method,
              ok: false,
              error: { code: 'remote_runtime_unavailable', message: 'unreachable' }
            }
          : ok({ runtimeId: 'runtime_b', capabilities })
      }
      if (method === 'orchestration.peerMailPull') {
        const items = pulls.shift()
        if (!items) {
          // A real pull waits there for mail; yielding keeps the loop from starving timers.
          await new Promise((resolve) => setImmediate(resolve))
        }
        return ok({ items: items ?? [] })
      }
      if (method === 'orchestration.peerMailAck') {
        return ok({})
      }
      const guard = await send?.prepareGuard?.(sendingConnection)
      guard?.()
      if (dialFailure) {
        throw dialFailure
      }
      const prepared = send?.prepareRequest?.({ params, envelope, measure: () => 0 })
      sent.push({
        method,
        params: record(prepared?.params ?? params),
        envelope: prepared?.envelope ?? envelope
      })
      await whileSending()
      const answer = answers[method]?.shift() ?? 'unreachable'
      if (answer === 'unreachable') {
        throw unreachable('runtime')
      }
      return 'result' in answer
        ? ok(answer.result)
        : {
            id: method,
            ok: false,
            error: { code: answer.error, message: answer.error, data: answer.data }
          }
    }
  })

  beforeEach(() => {
    server = { ...DEV_B }
    sent = []
    answers = {}
    statusAnswers = []
    dialFailure = undefined
    whileSending = async () => undefined
    pulls = []
    capabilities = [
      ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
      ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
    ]
    db = new OrchestrationDb(':memory:')
    runtime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport()
    })
    vi.spyOn(runtime, 'readMachineName').mockReturnValue('Mac A')
    const panes: Record<string, string> = { term_coord: COORDINATOR_PANE, term_other: OTHER_PANE }
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) => panes[handle] ?? null)
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockImplementation(
      (handle) => panes[handle] ?? null
    )
    runtime.setOrchestrationDb(db)
    dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  })

  afterEach(() => {
    vi.useRealTimers()
    runtime.stopOrchestrationFederationRelay()
    db.close()
    vi.restoreAllMocks()
  })

  function call(
    method: string,
    params: Record<string, unknown>,
    { pane = COORDINATOR_PANE, requestId }: { pane?: string; requestId?: string } = {}
  ): Promise<RpcResponse> {
    sequence += 1
    return dispatcher.dispatch({
      id: `call_${sequence}`,
      authToken: 'token',
      method,
      params,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: { paneKey: pane },
      ...(requestId ? { orchestrationRequestId: requestId } : {})
    })
  }

  const started = (dispatchId = 'ctx_b1'): Answer => ({
    result: { dispatchId, runId: 'run_on_b', run: { id: 'run_on_b' }, state: 'ready' }
  })

  async function startOnB(requestId = REQUEST) {
    answers['orchestration.workerStart'] = [started()]
    const response = await call(
      'orchestration.workerStart',
      { from: 'term_coord', on: 'devB', spec: 'build it', worktree: 'new-top-level' },
      { requestId }
    )
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    const receipt = record(response.result)
    return {
      taskId: String(receipt.taskId),
      runId: String(receipt.runId),
      dispatchId: String(receipt.dispatchId)
    }
  }

  it('asks an Orca Cloud workspace nothing when its prep refuses the start', async () => {
    const prep = vi.fn(async () => {
      throw new OrchestrationError('cloud_agent_signed_out', 'Claude is not signed in there.', {
        effectsApplied: false
      })
    })
    setCloudWorkerServerPrep(prep)
    try {
      const response = await call('orchestration.workerStart', {
        from: 'term_coord',
        on: 'devB',
        spec: 'build it',
        agent: 'claude',
        worktree: 'new-child',
        repo: 'id:repo_b'
      })
      expect(response.ok).toBe(false)
      expect(prep).toHaveBeenCalledWith({
        environmentId: 'env_b',
        serverName: 'devB',
        agent: 'claude'
      })
      expect(sent).toEqual([])
    } finally {
      setCloudWorkerServerPrep(null)
    }
  })

  it("wakes a worker's Orca Cloud workspace before sending it a follow-up", async () => {
    await startOnB()
    const prep = vi.fn(async () => {})
    setCloudWorkerServerPrep(prep)
    try {
      answers['orchestration.send'] = [{ result: { messageId: 'msg_fix' } }]
      const sentFix = await call('orchestration.send', {
        to: 'dispatch:ctx_b1',
        subject: 'Fix the failing check',
        body: 'CI failed on lint.',
        from: 'term_coord'
      })
      expect(sentFix.ok).toBe(true)
      expect(prep).toHaveBeenCalledWith({ environmentId: 'env_b', serverName: 'devB' })
    } finally {
      setCloudWorkerServerPrep(null)
    }
  })
})
