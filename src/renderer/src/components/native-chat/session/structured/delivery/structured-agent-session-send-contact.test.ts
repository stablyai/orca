import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mocks,
  SESSION,
  okSubmission,
  send,
  sendCalls
} from './structured-agent-session-message-sender.test-fixture'
import { STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS } from './structured-agent-session-send-runtime'
import { resetStructuredAgentSessionSendsForTests } from './structured-agent-session-message-sender'
import { noteStructuredAgentSessionFence } from './structured-agent-session-send-attempt'
import { useAppStore } from '@/store'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

describe('a send to a paired host that is out of contact', () => {
  const remote = { kind: 'environment', environmentId: 'env-1' } as const
  const unreached = (method: string) =>
    new RuntimeRpcCallError({
      id: method,
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: 'Could not connect' }
    })
  let hostUp = false

  beforeEach(() => {
    vi.useFakeTimers()
    mocks.call.mockReset()
    mocks.handBack.mockClear()
    noteStructuredAgentSessionFence(SESSION, 4)
    hostUp = false
    let verdict = false
    mocks.compatible.mockImplementation(async () => {
      if (!verdict) {
        throw unreached('status.get')
      }
    })
    // As main answers: its last failure stands until a forced check dials again.
    const getStatus = vi.fn(async (args: { force?: true }) => {
      verdict = args.force === true && hostUp
    })
    vi.stubGlobal('window', { api: { runtimeEnvironments: { getStatus } } })
    useAppStore.setState({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields that mark a direct pairing.
      runtimeEnvironments: [
        {
          id: 'env-1',
          preferredEndpointId: 'ws-1',
          endpoints: [{ id: 'ws-1', kind: 'websocket', endpoint: 'ws://192.0.2.1:6768' }]
        }
      ] as never
    })
  })
  afterEach(() => {
    resetStructuredAgentSessionSendsForTests()
    vi.useRealTimers()
    useAppStore.setState({ runtimeEnvironments: [] })
    vi.unstubAllGlobals()
  })

  it('sends once when the host answers again within the budget', async () => {
    mocks.call.mockImplementation(async (_target, _method, params) =>
      okSubmission(params.envelope.clientOperationId, 'accepted')
    )
    const a = send('a', { target: remote })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sendCalls()).toBe(0)
    expect(mocks.handBack).not.toHaveBeenCalled()
    hostUp = true
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await a.outcome).toBe('recorded')
    expect(sendCalls()).toBe(1)
    expect(mocks.handBack).not.toHaveBeenCalled()
  })

  it('gives the message back once at the deadline and never sends it later', async () => {
    const a = send('a', { target: remote })
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
    expect(await a.outcome).toBe('returned')
    hostUp = true
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
    expect(mocks.handBack).toHaveBeenCalledTimes(1)
    expect(sendCalls()).toBe(0)
  })

  it('never repeats a request that went out and lost its answer', async () => {
    hostUp = true
    mocks.call.mockRejectedValue(unreached('agentSession.send'))
    const a = send('a', { target: remote })
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS * 2)
    expect(await a.outcome).toBe('unconfirmed')
    expect(sendCalls()).toBe(1)
    expect(mocks.handBack).not.toHaveBeenCalled()
  })
})
