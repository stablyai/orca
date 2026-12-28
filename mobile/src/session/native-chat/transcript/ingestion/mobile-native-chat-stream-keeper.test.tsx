import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  createNativeChatMerger,
  replaceList
} from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-merge'
import { publishConnectionRevival } from '../../../../diagnostics/connection/connection-revival-signal'
import { createStableLogicalRpcClient } from '../../../../transport/connection/stable-logical-rpc-client'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../../../../transport/rpc/rpc-client-stream-registry'
import type { RpcResponse, RpcSuccess } from '../../../../transport/rpc/rpc-wire-types'
import {
  useMobileNativeChatSession,
  type MobileNativeChatSession
} from '../../conversation/use-mobile-native-chat-session'
import {
  applyMobileNativeChatStreamFrame,
  type MobileNativeChatStreamFrame
} from './mobile-native-chat-stream-frame'
import { createOpenCodeHistoryRefresh } from './mobile-opencode-history-refresh'

import {
  matchMobileNativeChatPending,
  type MobileNativeChatPendingMessage
} from '../sending/mobile-native-chat-pending-echo'
import { useMobileNativeChatPendingHistory } from './use-mobile-native-chat-pending-history'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))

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

function mountChat(client: RpcClient, pending: MobileNativeChatPendingMessage[] = []) {
  let visible = pending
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
    visible = matchMobileNativeChatPending(latest.messages, pending).visiblePending
    useMobileNativeChatPendingHistory(latest, visible)
    return null
  }
  act(() => void (mounted = create(createElement(Harness))))
  return {
    read: () => latest,
    visible: () => visible,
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

const openCodeRows = (...ids: number[]) => ids.map((id) => ({ ...row(id), transcriptOffset: id }))

it('removes deleted OpenCode rows from a replacement without splicing a partial replay into history', () => {
  const merger = createNativeChatMerger()
  const receive = (frame: MobileNativeChatStreamFrame) =>
    applyMobileNativeChatStreamFrame({
      merger,
      frame,
      limit: 40,
      replaceSnapshot: true,
      retainOpenCodePages: true
    })
  receive({
    type: 'snapshot',
    messages: openCodeRows(1, 2, 3, 4, 5, 6, 7),
    beforeOffset: 1,
    hasMore: true
  })
  receive({ type: 'replacement', messages: openCodeRows(3, 5, 6), beforeOffset: 3, hasMore: true })
  expect(merger.list.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm5', 'm6'])

  // A stale index after removing m4 would overwrite m6 with the next edit to m5.
  receive({ type: 'appended', messages: [{ ...row(5), transcriptOffset: 5, blocks: [] }] })
  expect(merger.list.map((m) => [m.id, m.blocks.length])).toEqual([
    ['m1', 1],
    ['m2', 1],
    ['m3', 1],
    ['m5', 0],
    ['m6', 1]
  ])
  receive({
    type: 'snapshot',
    resumed: true,
    messages: openCodeRows(3, 6),
    beforeOffset: 3,
    hasMore: true
  })
  expect(merger.list.map((m) => m.id)).toEqual(['m3', 'm6'])
})

it('distinguishes a failed split read from a verified empty OpenCode history', async () => {
  const merger = createNativeChatMerger()
  replaceList(merger, openCodeRows(1, 2, 3, 4))
  const replies = [
    { messages: openCodeRows(2), hasMore: true, beforeOffset: 2 },
    { error: 'older page unavailable' },
    { messages: [], hasMore: false, beforeOffset: 3 }
  ]
  const refresh = createOpenCodeHistoryRefresh({
    client: connection(async () => ok('page', replies.shift())).client,
    agent: 'opencode',
    sessionId: 'session',
    transcriptPath: null,
    merger,
    retryPageSize: 2,
    publish: (page) => replaceList(merger, page.messages)
  })!
  const verify = async () => {
    refresh.observe(
      { type: 'snapshot', messages: openCodeRows(3, 4), beforeOffset: 3, hasMore: true },
      { kind: 'messages', messages: merger.list }
    )
    await vi.advanceTimersByTimeAsync(0)
    return merger.list.map((message) => message.id)
  }
  expect(await verify()).toEqual(['m1', 'm2', 'm3', 'm4'])
  expect(await verify()).toEqual(['m3', 'm4'])
})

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
})

it('finds a sent prompt left behind by a reconnect gap without losing a queued send', async () => {
  const prompt = { ...row(1), role: 'user' as const }
  const replies = Array.from({ length: 60 }, (_, i) => row(i + 2))
  const host = connection(async () =>
    ok('page', {
      messages: [row(0), prompt, ...replies.slice(0, 20)],
      beforeOffset: 0,
      hasMore: false
    })
  )
  const pending: MobileNativeChatPendingMessage[] = []
  const chat = mountChat(host.client, pending)
  host.push(snapshot([0]))
  pending.push(
    { id: 'sent', text: 'row 1', afterMessageId: 'm0', sentAt: 999999 },
    {
      id: 'queued',
      text: 'next',
      afterMessageId: 'm0',
      sentAt: 1000000,
      queuedDuringWorkingEpoch: 1
    }
  )
  host.push({ type: 'end' })
  wait(1000)
  await act(async () =>
    host.push({ type: 'snapshot', messages: replies.slice(20), hasMore: true, beforeOffset: 220 })
  )
  expect(chat.visible().map((entry) => entry.id)).toEqual(['queued'])
  expect(chat.ids().filter((id) => id === 'm1')).toHaveLength(1)
  expect(chat.ids().at(-1)).toBe('m61')
})
