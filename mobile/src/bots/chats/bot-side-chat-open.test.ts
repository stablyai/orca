import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { peerBoundRpcClient } from '../../worktree/execution-hosts/peer-bound-rpc-client'
import {
  buildBotSideChatStartOptions,
  createMobileBotLinkNavigationTracker,
  resolveMobileBotLinkSource
} from './bot-side-chat-open'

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
  it('omits expectedRuntimeSource when sourceId is absent, pins it when present, and forwards beforeSend', () => {
    const beforeSend = vi.fn()
    expect(buildBotSideChatStartOptions()).toEqual({ failWhenDisconnected: true })
    expect(buildBotSideChatStartOptions({ runtimeId: 'rt-1' })).toEqual({
      failWhenDisconnected: true
    })
    expect(
      buildBotSideChatStartOptions({ sourceId: 'inst-1', runtimeId: 'rt-1' }, beforeSend)
    ).toEqual({
      failWhenDisconnected: true,
      beforeSend,
      envelope: {
        expectedRuntimeSource: { sourceId: 'inst-1', runtimeId: 'rt-1' }
      }
    })
  })

  it('preserves executionHost, expectedPeerFingerprint, expectedRuntimeSource, and beforeSend on relayed hosts', async () => {
    const sendRequest = vi.fn<SendRequestFn>().mockResolvedValue({
      id: 'req-1',
      ok: true,
      result: { sessionId: 'side-1' }
    })
    const beforeSend = vi.fn()
    const base = createFakeClient(sendRequest)
    const server = scopeRpcClientToExecutionHost(base, 'runtime:srv-1')
    const scoped = peerBoundRpcClient(server, 'peer-fp-1')

    await scoped.sendRequest(
      'bots.session.start',
      { botId: 'bot-1' },
      buildBotSideChatStartOptions({ sourceId: 'inst-srv', runtimeId: 'rt-srv' }, beforeSend)
    )

    expect(sendRequest).toHaveBeenCalledWith(
      'bots.session.start',
      { botId: 'bot-1' },
      {
        failWhenDisconnected: true,
        beforeSend,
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

describe('resolveMobileBotLinkSource', () => {
  it('derives side-chat runtime source from computer when explicit runtimeId is absent', () => {
    expect(
      resolveMobileBotLinkSource({ installationId: 'inst-1', runtimeId: 'rt-1' }, undefined, true)
    ).toEqual({ sourceId: 'inst-1', runtimeId: 'rt-1' })
  })

  it('prefers explicit runtimeId when installationId is present and returns undefined when incomplete', () => {
    expect(
      resolveMobileBotLinkSource(
        { installationId: 'inst-1', runtimeId: 'rt-1' },
        'rt-explicit',
        true
      )
    ).toEqual({ sourceId: 'inst-1', runtimeId: 'rt-explicit' })
    expect(
      resolveMobileBotLinkSource(
        { installationId: 'inst-1', runtimeId: 'rt-1' },
        'rt-explicit',
        undefined
      )
    ).toEqual({ sourceId: 'inst-1', runtimeId: 'rt-explicit' })
    expect(resolveMobileBotLinkSource({ runtimeId: 'rt-1' }, undefined, true)).toBeUndefined()
    expect(
      resolveMobileBotLinkSource({ installationId: 'inst-1' }, undefined, true)
    ).toBeUndefined()
  })

  it('keeps an explicit runtime pin even when installationId is absent', () => {
    expect(resolveMobileBotLinkSource({ runtimeId: 'rt-1' }, 'rt-explicit', undefined)).toEqual({
      sourceId: undefined,
      runtimeId: 'rt-explicit'
    })
    expect(resolveMobileBotLinkSource({}, 'rt-explicit', true)).toEqual({
      sourceId: undefined,
      runtimeId: 'rt-explicit'
    })
  })

  it('leaves non-side-chat opens without explicit runtimeId unbound', () => {
    expect(
      resolveMobileBotLinkSource(
        { installationId: 'inst-1', runtimeId: 'rt-1' },
        undefined,
        undefined
      )
    ).toBeUndefined()
  })
})

describe('createMobileBotLinkNavigationTracker', () => {
  it('invalidates the open if user navigates during host discovery before createGuard runs', () => {
    let published = 1
    const tracker = createMobileBotLinkNavigationTracker()
    tracker.notePendingLink(1)

    // User opens Settings while host discovery is still pending.
    tracker.onNavigationState(false)

    const current = tracker.createGuard(1, () => published)
    expect(current()).toBe(false)

    // Returning to Home later does not revive the superseded link.
    tracker.onNavigationState(true)
    expect(current()).toBe(false)
  })

  it('absorbs the link handler dismissTo Home transition without self-cancelling, then invalidates on subsequent navigation', () => {
    let published = 1
    const tracker = createMobileBotLinkNavigationTracker()
    tracker.notePendingLink(1)

    // Link handler's own router.dismissTo('/') lands on Home during discovery.
    tracker.onNavigationState(true)
    // Repeated notePendingLink (e.g., continueBotLink) preserves the same baseline.
    tracker.notePendingLink(1)

    const current = tracker.createGuard(1, () => published)
    expect(current()).toBe(true)

    // Subsequent user navigation away from Home supersedes the in-flight open.
    tracker.onNavigationState(false)
    expect(current()).toBe(false)
    // Returning to Home afterwards stays superseded.
    tracker.onNavigationState(true)
    expect(current()).toBe(false)
  })

  it('absorbs a late dismissTo Home landing after createGuard and invalidates on newer published links', () => {
    let published = 1
    const tracker = createMobileBotLinkNavigationTracker()
    tracker.notePendingLink(2)

    const current = tracker.createGuard(2, () => published)
    expect(current()).toBe(true)

    // Late router.dismissTo('/') commit lands on Home after fast cached discovery.
    tracker.onNavigationState(true)
    expect(current()).toBe(true)

    // Newer published link supersedes the open immediately.
    published = 2
    expect(current()).toBe(false)
  })
})
