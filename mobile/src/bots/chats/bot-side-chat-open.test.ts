import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { peerBoundRpcClient } from '../../worktree/execution-hosts/peer-bound-rpc-client'
import { buildBotSideChatStartOptions, createMobileBotLinkOpenGuard } from './bot-side-chat-open'

type SendRequestFn = (
  method: string,
  params?: unknown,
  options?: SendRequestOptions
) => Promise<RpcResponse>

function createFakeClient(sendRequest: SendRequestFn): RpcClient {
  return {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

describe('buildBotSideChatStartOptions', () => {
  it('omits expectedRuntimeSource when sourceId is absent and pins it when present', () => {
    expect(buildBotSideChatStartOptions()).toEqual({ failWhenDisconnected: true })
    expect(buildBotSideChatStartOptions({ runtimeId: 'rt-1' })).toEqual({
      failWhenDisconnected: true
    })
    expect(buildBotSideChatStartOptions({ sourceId: 'inst-1', runtimeId: 'rt-1' })).toEqual({
      failWhenDisconnected: true,
      envelope: {
        expectedRuntimeSource: { sourceId: 'inst-1', runtimeId: 'rt-1' }
      }
    })
  })

  it('preserves executionHost and expectedPeerFingerprint alongside expectedRuntimeSource on relayed hosts', async () => {
    const sendRequest = vi.fn<SendRequestFn>().mockResolvedValue({
      id: 'req-1',
      ok: true,
      result: { sessionId: 'side-1' }
    })
    const base = createFakeClient(sendRequest)
    const server = scopeRpcClientToExecutionHost(base, 'runtime:srv-1')
    const scoped = peerBoundRpcClient(server, 'peer-fp-1')

    await scoped.sendRequest(
      'bots.session.start',
      { botId: 'bot-1' },
      buildBotSideChatStartOptions({ sourceId: 'inst-srv', runtimeId: 'rt-srv' })
    )

    expect(sendRequest).toHaveBeenCalledWith(
      'bots.session.start',
      { botId: 'bot-1' },
      {
        failWhenDisconnected: true,
        envelope: {
          expectedRuntimeSource: { sourceId: 'inst-srv', runtimeId: 'rt-srv' },
          expectedPeerFingerprint: 'peer-fp-1',
          executionHost: 'runtime:srv-1'
        }
      }
    )

    sendRequest.mockClear()
    await base.sendRequest(
      'bots.session.start',
      { botId: 'bot-1' },
      buildBotSideChatStartOptions({ sourceId: 'inst-local', runtimeId: 'rt-local' })
    )
    expect(sendRequest).toHaveBeenCalledWith(
      'bots.session.start',
      { botId: 'bot-1' },
      {
        failWhenDisconnected: true,
        envelope: {
          expectedRuntimeSource: { sourceId: 'inst-local', runtimeId: 'rt-local' }
        }
      }
    )
  })
})

describe('createMobileBotLinkOpenGuard', () => {
  it('invalidates on either a newer bot link or intervening in-app navigation', () => {
    let published = 1
    let navigated = 5
    const current = createMobileBotLinkOpenGuard(
      () => published,
      () => navigated
    )
    expect(current()).toBe(true)

    navigated = 6
    expect(current()).toBe(false)

    navigated = 5
    expect(current()).toBe(true)

    published = 2
    expect(current()).toBe(false)
  })
})
