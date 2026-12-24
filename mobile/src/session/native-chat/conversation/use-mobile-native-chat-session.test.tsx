import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import {
  useMobileNativeChatSession,
  type MobileNativeChatSession
} from './use-mobile-native-chat-session'

const msg = (id: string, text: string): NativeChatMessage => ({
  id,
  role: 'assistant',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text }]
})

function createStableClient(initialState: ConnectionState) {
  let state = initialState
  const subscriptions: { listener: (result: unknown) => void; unsubscribed: boolean }[] = []
  const client: RpcClient = {
    sendRequest: async () => ({ id: '1', ok: true as const, result: null }),
    subscribe: (_method, _params, listener) => {
      const record = { listener, unsubscribed: false }
      subscriptions.push(record)
      return () => {
        record.unsubscribed = true
      }
    },
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => (state === 'connected' ? 1 : null),
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return {
    client,
    subscriptions,
    setState(next: ConnectionState) {
      state = next
    }
  }
}

let mounted: ReactTestRenderer | null = null

afterEach(() => {
  act(() => mounted?.unmount())
  mounted = null
})

function mountSession(client: RpcClient, sessionId: string, initialConnected: boolean) {
  let latest: MobileNativeChatSession | null = null
  const sourceIdentity = `host-${sessionId}::repo::/work`
  function Harness({ connected }: { connected: boolean }) {
    latest = useMobileNativeChatSession({
      client,
      connected,
      sourceIdentity,
      agent: 'claude',
      sessionId,
      transcriptPath: null
    })
    return null
  }
  act(() => {
    mounted = create(createElement(Harness, { connected: initialConnected }))
  })
  return {
    read: () => latest!,
    setConnected(connected: boolean) {
      act(() => mounted?.update(createElement(Harness, { connected })))
    }
  }
}

describe('useMobileNativeChatSession reconnect recovery', () => {
  it('clears a stream error and resubscribes on reconnect with the same stable client while preserving cached rows', () => {
    const stable = createStableClient('connected')
    const session = mountSession(stable.client, 'sess-reconnect-1', true)
    expect(stable.subscriptions).toHaveLength(1)

    act(() =>
      stable.subscriptions[0]!.listener({
        type: 'snapshot',
        messages: [msg('m1', 'hello')],
        hasMore: false
      })
    )
    expect(session.read().status).toBe('ready')
    expect(session.read().messages.map((m) => m.id)).toEqual(['m1'])

    act(() =>
      stable.subscriptions[0]!.listener({ type: 'error', message: 'Connection interrupted' })
    )
    expect(session.read().status).toBe('error')

    stable.setState('disconnected')
    session.setConnected(false)
    expect(stable.subscriptions[0]!.unsubscribed).toBe(true)
    expect(session.read().status).toBe('loading')
    expect(session.read().transcriptLoading).toBe(true)
    expect(session.read().error).toBeUndefined()
    expect(session.read().messages.map((m) => m.id)).toEqual(['m1'])

    stable.setState('connected')
    session.setConnected(true)
    expect(stable.subscriptions).toHaveLength(2)
    expect(session.read().status).toBe('loading')

    act(() =>
      stable.subscriptions[1]!.listener({
        type: 'snapshot',
        messages: [msg('m1', 'hello'), msg('m2', 'back online')],
        hasMore: false
      })
    )
    expect(session.read().status).toBe('ready')
    expect(session.read().messages.map((m) => m.id)).toEqual(['m1', 'm2'])
  })

  it('waits to subscribe while disconnected and attaches once connected', () => {
    const stable = createStableClient('disconnected')
    const session = mountSession(stable.client, 'sess-reconnect-2', false)
    expect(stable.subscriptions).toHaveLength(0)

    stable.setState('connected')
    session.setConnected(true)
    expect(stable.subscriptions).toHaveLength(1)

    act(() =>
      stable.subscriptions[0]!.listener({
        type: 'snapshot',
        messages: [msg('m1', 'attached')],
        hasMore: false
      })
    )
    expect(session.read().status).toBe('ready')
    expect(session.read().messages.map((m) => m.id)).toEqual(['m1'])
  })
})
