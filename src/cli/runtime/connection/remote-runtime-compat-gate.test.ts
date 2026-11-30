import { expect, it } from 'vitest'
import type {
  RuntimeRpcFailure,
  RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  MIN_COMPATIBLE_RUNTIME_SERVER_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../shared/remote-runtime/protocol/protocol-version'
import { RemoteRuntimeCompatGate } from './remote-runtime-compat-gate'

const CONNECTION: PairedRuntimeConnection = {
  endpoint: 'wss://paired.example:6768',
  hostPublicKeyB64: 'aG9zdA==',
  credential: { kind: 'token', deviceToken: 'device-token' }
}

function statusOf(runtimeId: string): RuntimeStatus {
  return {
    runtimeId,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 0,
    liveLeafCount: 0,
    runtimeProtocolVersion: Math.max(
      RUNTIME_PROTOCOL_VERSION,
      MIN_COMPATIBLE_RUNTIME_SERVER_VERSION
    ),
    minCompatibleRuntimeClientVersion: 0
  }
}

/** The paired runtime now running, and the requests that reached it. As the real transport keeps
 *  it, a request with a status preflight goes out on the socket that read that status, and only
 *  once the caller's check of it passed. */
function pairedRuntime(runtimeId: string) {
  const reached: string[] = []
  const answer = (method: string): RuntimeRpcFailure => {
    reached.push(method)
    return { id: method, ok: false, error: { code: 'answered', message: 'The runtime answered.' } }
  }
  const transport = {
    sendWebSocketRequest: async <TResult>(
      _connection: PairedRuntimeConnection,
      method: string
    ): Promise<RuntimeRpcResponse<TResult>> => answer(method),
    sendWebSocketRequestWithStatusPreflight: async <TResult>(
      _connection: PairedRuntimeConnection,
      method: string,
      _params: unknown,
      _timeoutMs: number,
      validateStatus: (response: RuntimeRpcResponse<RuntimeStatus>) => void
    ): Promise<RuntimeRpcResponse<TResult>> => {
      validateStatus({ id: 'status', ok: true, result: statusOf(runtimeId), _meta: { runtimeId } })
      return answer(method)
    }
  }
  return { transport, reached }
}

it('sends a pinned request only to the runtime its caller read', async () => {
  const gate = new RemoteRuntimeCompatGate('/tmp/orca-test-user-data', null)
  // The caller read rt_1's capabilities; rt_2, perhaps an older Orca, runs there now.
  const restarted = pairedRuntime('rt_2')

  await expect(
    gate.send({
      transport: restarted.transport,
      connection: CONNECTION,
      method: 'orchestration.workerStart',
      params: {},
      timeoutMs: 1_000,
      pinnedRuntimeId: 'rt_1'
    })
  ).rejects.toMatchObject({ code: 'runtime_unavailable', data: { requestSent: false } })
  expect(restarted.reached).toEqual([])

  const same = pairedRuntime('rt_1')
  await gate.send({
    transport: same.transport,
    connection: CONNECTION,
    method: 'orchestration.workerStart',
    params: {},
    timeoutMs: 1_000,
    pinnedRuntimeId: 'rt_1'
  })
  expect(same.reached).toEqual(['orchestration.workerStart'])
})
