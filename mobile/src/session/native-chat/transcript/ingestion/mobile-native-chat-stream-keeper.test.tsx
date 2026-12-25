import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { publishConnectionRevival } from '../../../../diagnostics/connection/connection-revival-signal'
import { BridgeClientSubscriptions } from '../../../../mobile-web-shell/bridge/client-state/bridge-client-subscriptions'
import { BridgeHostSubscriptions } from '../../../../mobile-web-shell/host-streams/bridge-host-subscriptions'
import { createStableLogicalRpcClient } from '../../../../transport/connection/stable-logical-rpc-client'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../../../../transport/rpc/rpc-client-stream-registry'
import type { RpcResponse, RpcSuccess } from '../../../../transport/rpc/rpc-wire-types'
import {
  useMobileNativeChatSession,
  type MobileNativeChatSession
} from '../../conversation/use-mobile-native-chat-session'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
const { relayHostsFeed } = await import('../../../../worktree/execution-hosts/relay-hosts-feed')
const { serverRouteRpcClient } =
  await import('../../../../worktree/execution-hosts/server-route-rpc-client')

const row = (n: number): NativeChatMessage => ({
  id: `m${n}`,
  role: 'assistant',
  source: 'transcript',
  timestamp: n,
  transcriptOrder: n * 10,
  blocks: [{ type: 'text', text: `row ${n}` }]
})
const snapshot = (rows: number[], extra: object = {}) => ({
  type: 'snapshot',
  messages: rows.map(row),
  hasMore: true,
  beforeOffset: rows[0]! * 10,
  ...extra
})

type OpenParams = { subscriptionId: string; resumeAfter?: unknown }
const isOpenParams = (params: unknown): params is OpenParams =>
  typeof params === 'object' && params !== null && 'subscriptionId' in params

/** One physical connection: the real stream registry over a recorded wire. */
function connection(answer: RpcClient['sendRequest'] = async () => ok('r', null)) {
  const opens: { id: string; params: OpenParams }[] = []
  let ids = 0
  const wire = { writable: true }
  const registry = new RpcClientStreamRegistry({
    nextId: () => `f${++ids}`,
    getState: () => 'connected',
    sendFrame: ({ id, method, params }) => {
      if (method === 'nativeChat.subscribe' && isOpenParams(params)) {
        opens.push({ id, params })
      }
      return wire.writable
    }
  })
  const client: RpcClient = {
    sendRequest: answer,
    subscribe: (...args) => registry.subscribe(...args),
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  const deliver = (response: RpcResponse) => act(() => void registry.handleResponse(response))
  return {
    client,
    opens,
    wire,
    push: (result: unknown) => deliver({ ...ok(opens.at(-1)!.id, result), streaming: true }),
    fail: (code = 'remote_runtime_unavailable') =>
      deliver({ id: opens.at(-1)!.id, ok: false, error: { code, message: 'down' } })
  }
}

function ok(id: string, result: unknown): RpcSuccess {
  return { id, ok: true, result, _meta: { runtimeId: 'host' } }
}

let mounted: ReactTestRenderer | null = null
let chats = 0
beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  act(() => mounted?.unmount())
  mounted = null
  vi.useRealTimers()
})
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

function mountChat(client: RpcClient) {
  let latest!: MobileNativeChatSession
  type Props = { connected?: boolean; sessionId?: string }
  const chat = `chat-${++chats}`
  function Harness({ connected = true, sessionId = chat }: Props) {
    latest = useMobileNativeChatSession({
      client,
      connected,
      sourceIdentity: chat,
      agent: 'claude',
      sessionId,
      transcriptPath: null
    })
    return null
  }
  act(() => void (mounted = create(createElement(Harness))))
  return {
    read: () => latest,
    ids: () => latest.messages.map((message) => message.id),
    update: (props: Props) => act(() => mounted!.update(createElement(Harness, props)))
  }
}

/** Fails every open until none is waiting; each step is longer than any retry delay. */
function exhaust(host: ReturnType<typeof connection>, beforeFailure?: () => void) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    beforeFailure?.()
    host.fail()
    wait(31_000)
  }
}

describe('a terminal chat stream that ends while the host stays connected', () => {
  it('resumes after the newest row and keeps the older page and its cursor', async () => {
    const pages: unknown[] = []
    const host = connection(async (_method, params) => {
      pages.push(params)
      return ok('page', { messages: [row(3), row(4)], hasMore: true, beforeOffset: 30 })
    })
    const chat = mountChat(host.client)
    host.push(snapshot([5, 6]))
    await act(async () => chat.read().loadEarlier())
    host.push({ type: 'appended', messages: [row(7)] })

    host.push({ type: 'end' })
    wait(999)
    expect(host.opens).toHaveLength(1)
    wait(1)
    expect(host.opens).toHaveLength(2)
    expect(host.opens[1]!.params.resumeAfter).toEqual({
      id: 'm7',
      transcriptOrder: 70,
      timestamp: 7
    })
    expect(host.opens[1]!.params.subscriptionId).not.toBe(host.opens[0]!.params.subscriptionId)

    host.push(snapshot([7, 8], { resumed: true }))
    expect(chat.ids()).toEqual(['m3', 'm4', 'm5', 'm6', 'm7', 'm8'])
    expect(chat.read().status).toBe('ready')
    await act(async () => chat.read().loadEarlier())
    expect(pages[1]).toMatchObject({ beforeOffset: 30 })
    wait(600_000)
    expect(host.opens).toHaveLength(2)
  })

  it('drops an older page that lands after a reopened stream replaced the window', async () => {
    let settle!: (response: RpcResponse) => void
    const host = connection(() => new Promise((resolve) => (settle = resolve)))
    const chat = mountChat(host.client)
    host.push(snapshot([5, 6]))
    act(() => chat.read().loadEarlier())
    host.fail()
    wait(1_000)
    host.push(snapshot([90, 91]))
    await act(async () => settle(ok('page', { messages: [row(4)], hasMore: false })))
    expect(chat.ids()).toEqual(['m90', 'm91'])
    expect(chat.read().hasMore).toBe(true)
  })

  it.each(['unauthorized', 'forbidden', 'method_not_found'])('does not retry %s', (code) => {
    const host = connection()
    mountChat(host.client)
    host.fail(code)
    act(() => publishConnectionRevival('app-resume'))
    wait(600_000)
    expect(host.opens).toHaveLength(1)
  })

  it.each([
    ['nothing', undefined],
    ['a pending snapshot', { type: 'snapshot', messages: [], hasMore: false, pending: true }],
    ['an error snapshot', { type: 'snapshot', messages: [], hasMore: false, error: 'locked' }],
    ['rows that did not last', snapshot([1])]
  ])('stops after three retries when each open brings %s', (_name, frame) => {
    const host = connection()
    const chat = mountChat(host.client)
    exhaust(host, () => frame && host.push(frame))
    act(() => publishConnectionRevival('app-resume'))
    act(() => publishConnectionRevival('network-change'))
    wait(600_000)
    expect(host.opens).toHaveLength(4)
    expect(chat.read().status).toBe('error')
  })

  it('app resume spends a waiting retry early without adding one', () => {
    const host = connection()
    mountChat(host.client)
    for (let attempt = 0; attempt < 4; attempt += 1) {
      host.fail()
      act(() => publishConnectionRevival('app-resume'))
    }
    wait(600_000)
    expect(host.opens).toHaveLength(4)
  })

  it('stops when the frame cannot be written', () => {
    const host = connection()
    host.wire.writable = false
    mountChat(host.client)
    wait(600_000)
    expect(host.opens).toHaveLength(4)
  })

  it('a stream that delivered and lasted restores the retries', () => {
    const host = connection()
    mountChat(host.client)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      host.fail()
      wait(31_000)
    }
    host.push(snapshot([1]))
    wait(10_000)
    exhaust(host)
    wait(600_000)
    expect(host.opens).toHaveLength(7)
  })

  it.each([
    ['a disconnect', { connected: false }, 0],
    ['another chat', { sessionId: 'other-chat' }, 1]
  ])('%s cancels the waiting retry', (_name, props, newOpens) => {
    const host = connection()
    const chat = mountChat(host.client)
    host.fail()
    chat.update(props)
    wait(600_000)
    expect(host.opens).toHaveLength(1 + newOpens)
  })

  it('unmounting cancels the waiting retry', () => {
    const host = connection()
    mountChat(host.client)
    host.fail()
    act(() => mounted!.unmount())
    mounted = null
    wait(600_000)
    expect(host.opens).toHaveLength(1)
  })
})

describe('a new connection the chat does not see as a disconnect', () => {
  it.each([
    ['live', (host: ReturnType<typeof connection>) => host.push(snapshot([1]))],
    ['waiting to retry', (host: ReturnType<typeof connection>) => host.fail()],
    ['out of retries', (host: ReturnType<typeof connection>) => exhaust(host)]
  ])('a path switch opens one stream when the old one is %s', async (_name, arrange) => {
    const relay = connection()
    const lan = connection()
    const client = createStableLogicalRpcClient(relay.client, 'relay')
    const chat = mountChat(client)
    arrange(relay)
    const before = relay.opens.length
    await act(async () => client.migrateTo(lan.client, 'lan'))
    lan.push(snapshot([1, 2]))
    wait(600_000)
    expect(relay.opens).toHaveLength(before)
    expect(lan.opens).toHaveLength(1)
    expect(chat.ids()).toEqual(['m1', 'm2'])
    expect(chat.read().status).toBe('ready')
  })

  it('a path switch renews the retries of a live stream that had none left', async () => {
    const relay = connection()
    const lan = connection()
    const client = createStableLogicalRpcClient(relay.client, 'relay')
    mountChat(client)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      relay.fail()
      wait(31_000)
    }
    await act(async () => client.migrateTo(lan.client, 'lan'))
    expect(lan.opens).toHaveLength(1)
    exhaust(lan)
    wait(600_000)
    expect(relay.opens).toHaveLength(4)
    expect(lan.opens).toHaveLength(4)
  })

  it('a relayed server coming back opens one stream; an unchanged server list opens none', async () => {
    let relay = 'ready'
    const host = connection(async (method) =>
      ok(
        'r',
        method === 'mobileRelay.hosts.list'
          ? { hosts: [{ hostId: 'runtime:box', label: 'Box', health: 'available', relay }] }
          : { installationIds: [] }
      )
    )
    const stopPolling = relayHostsFeed(host.client).subscribe(() => {}, false)
    const poll = () => act(async () => void (await vi.advanceTimersByTimeAsync(3_000)))
    await poll()
    mountChat(serverRouteRpcClient(host.client, 'runtime:box'))
    exhaust(host)
    await poll()
    await poll()
    expect(host.opens).toHaveLength(4)
    relay = 'unavailable'
    await poll()
    relay = 'ready'
    await poll()
    expect(host.opens).toHaveLength(5)
    stopPolling()
  })
})

it('frees the page bridge slot of every failed stream', () => {
  const host = connection()
  const toPage: string[] = []
  const shell = new BridgeHostSubscriptions({
    client: host.client,
    post: (json) => toPage.push(json),
    onBinaryFrameDropped: () => {}
  })
  const page = new BridgeClientSubscriptions({
    send: (frame) => {
      if (frame.type === 'subscribe') {
        shell.start(frame.id, frame.method, frame.params)
      } else if (frame.type === 'cancel') {
        shell.cancel(frame.id, null)
      }
      return true
    },
    onDroppedBinaryFrame: () => {}
  })
  const pageIds: string[] = []
  mountChat({
    ...host.client,
    subscribe: (method, params, listener) => {
      const id = `p${pageIds.length}`
      pageIds.push(id)
      page.open(id, method, params, listener)
      return () => page.cancel(id)
    }
  })
  for (let attempt = 0; attempt < 4; attempt += 1) {
    host.fail()
    act(() => toPage.splice(0).forEach((json) => page.deliver(JSON.parse(json), json.length)))
    wait(31_000)
  }
  expect(pageIds).toHaveLength(4)
  expect(pageIds.filter((id) => page.has(id))).toEqual([])
  expect(shell.size).toBe(0)
})
