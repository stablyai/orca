// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { tagRuntimeSubscriptionReplayResponse } from '../../../../../shared/remote-runtime/rpc/runtime-subscription-replay'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { onMcpServersChanged } from '@/lib/mcp-servers-changed-window-event'

let capturedOnResponse: ((response: RuntimeRpcResponse<unknown>) => void) | null = null

vi.mock('../environment-revisions/runtime-environment-revision', () => ({
  getRuntimeEnvironmentRevision: () => 1
}))

vi.mock('../environment-revisions/runtime-environment-pairing-refresh', () => ({
  subscribeRuntimeEnvironment: vi.fn(
    async (
      _request: unknown,
      handlers: { onResponse: (response: RuntimeRpcResponse<unknown>) => void }
    ) => {
      capturedOnResponse = handlers.onResponse
      return { unsubscribe: vi.fn() }
    }
  )
}))

vi.mock('../../browser/client-hosting/browser-client-host-request-answer', () => ({
  answerBrowserClientHostRequest: vi.fn()
}))

vi.mock('@/store/github/refresh/remote-host-pr-auto-refresh-cadence-sync', () => ({
  readHostPRAutoRefreshCadence: vi.fn()
}))

import { subscribeRuntimeClientEvents } from './runtime-client-events'

afterEach(() => {
  capturedOnResponse = null
})

describe('subscribeRuntimeClientEvents', () => {
  it('emits mcp-servers-changed on ready and reconnect replay for that environment host', async () => {
    const envId = 'env-paired-1'
    const hostId = toRuntimeExecutionHostId(envId)
    const onChanged = vi.fn()
    const onReplayed = vi.fn()
    const stop = onMcpServersChanged(onChanged, hostId)

    try {
      await subscribeRuntimeClientEvents(envId, vi.fn(), vi.fn(), onReplayed)
      expect(capturedOnResponse).not.toBeNull()

      const readyResponse: RuntimeRpcResponse<unknown> = {
        id: 'sub-1',
        ok: true,
        result: { type: 'ready' },
        _meta: { runtimeId: 'rt-1' }
      }
      capturedOnResponse?.(readyResponse)
      expect(onChanged).toHaveBeenCalledTimes(1)
      expect(onReplayed).not.toHaveBeenCalled()

      const replayedReadyResponse: RuntimeRpcResponse<unknown> =
        tagRuntimeSubscriptionReplayResponse({
          id: 'sub-2',
          ok: true,
          result: { type: 'ready' },
          _meta: { runtimeId: 'rt-1' }
        })
      capturedOnResponse?.(replayedReadyResponse)
      expect(onChanged).toHaveBeenCalledTimes(2)
      expect(onReplayed).toHaveBeenCalledTimes(1)
    } finally {
      stop()
    }
  })
})
