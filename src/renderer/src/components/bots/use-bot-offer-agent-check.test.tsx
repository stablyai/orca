// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

type RpcReply = { agents?: string[]; unavailable?: Record<string, string> }
const pendingReplies: ((reply: RpcReply) => void)[] = []
const callRuntimeRpcMock = vi.fn(
  () =>
    new Promise<RpcReply>((resolve) => {
      pendingReplies.push(resolve)
    })
)

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: () => callRuntimeRpcMock()
}))

vi.mock('@/lib/bot-hosts', () => ({
  botHostTarget: (hostId: ExecutionHostId) => hostId
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: { runtimeEnvironments: [] }) => unknown) =>
    selector({ runtimeEnvironments: [] })
}))

import { useBotOfferAgentCheck } from './use-bot-offer-agent-check'

describe('useBotOfferAgentCheck retry invalidation', () => {
  beforeEach(() => {
    pendingReplies.length = 0
    callRuntimeRpcMock.mockClear()
  })

  it.each([10, 100])(
    'keeps %i rapid retries on one replacement host request and preserves a newer answer',
    async (retries) => {
      const hostId: ExecutionHostId = `ssh:retry-${retries}`
      const cardA = renderHook(() => useBotOfferAgentCheck(hostId, 'claude'))
      const cardB = renderHook(() => useBotOfferAgentCheck(hostId, 'claude'))
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)

      // Initial answer: claude check-failed on this computer.
      await act(async () => {
        pendingReplies.shift()?.({
          agents: ['codex'],
          unavailable: { claude: 'check-failed' }
        })
      })
      await waitFor(() => {
        expect(cardA.result.current.check).toEqual({ kind: 'unavailable', reason: 'check-failed' })
        expect(cardB.result.current.check).toEqual({ kind: 'unavailable', reason: 'check-failed' })
      })

      // First retry invalidates the stale settled answer and starts one replacement request.
      act(() => {
        cardA.result.current.recheck()
      })
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)

      // Repeated retries while the replacement request is pending must keep it as one request.
      for (let i = 1; i < retries; i += 1) {
        act(() => {
          cardA.result.current.recheck()
        })
      }
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)

      // Newer successful answer settles; cardA becomes ready.
      await act(async () => {
        pendingReplies.shift()?.({
          agents: ['claude', 'codex'],
          unavailable: {}
        })
      })
      await waitFor(() => {
        expect(cardA.result.current.check).toEqual({ kind: 'ready' })
      })

      // cardB still holds the stale check-failed answer; retrying it must reuse the newer answer.
      expect(cardB.result.current.check).toEqual({ kind: 'unavailable', reason: 'check-failed' })
      act(() => {
        cardB.result.current.recheck()
      })
      expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
      await waitFor(() => {
        expect(cardB.result.current.check).toEqual({ kind: 'ready' })
      })
    }
  )
})
