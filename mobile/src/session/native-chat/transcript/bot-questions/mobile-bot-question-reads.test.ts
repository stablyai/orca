import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotItemShowRead } from '../../../../../../src/shared/bots/bot-item-schema'
import type { BotItem, BotItemEvent } from '../../../../../../src/shared/bots/items/bot-items'
import { hostBotsKey } from '../../../../bots/core/host-bots-read'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../../transport/rpc/rpc-wire-types'
import { HOST_REFRESH_FALLBACK_MS } from '../../../../worktree/execution-hosts/host-worktree-refresh'
import {
  rereadMobileBotQuestion,
  useMobileBotQuestion,
  type MobileBotQuestionLive
} from './mobile-bot-question-reads'

const { appStateListeners, mockAppState } = vi.hoisted(() => {
  const listeners = new Set<(state: string) => void>()
  return {
    appStateListeners: listeners,
    mockAppState: {
      currentState: 'active',
      addEventListener: (_event: string, listener: (state: string) => void) => {
        listeners.add(listener)
        return {
          remove() {
            listeners.delete(listener)
          }
        }
      }
    }
  }
})

vi.mock('react-native', () => ({
  AppState: mockAppState
}))

function setMockAppState(state: string): void {
  mockAppState.currentState = state
  for (const listener of appStateListeners) {
    listener(state)
  }
}

const event = (id: string, kind: 'bot' | 'owner', data: Record<string, unknown>): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: kind === 'bot' ? { kind, botId: 'b1', chatId: 'c1' } : { kind },
  data,
  at: 1
})

const askEvent = (id: string, prompt: string): BotItemEvent =>
  event(id, 'bot', {
    text: prompt,
    ask: { questions: [{ prompt, options: [{ label: 'Yes' }, { label: 'No' }] }] }
  })

const makeItem = (uid: string, over: Partial<BotItem> = {}): BotItem => ({
  uid,
  number: 1,
  owner: { botId: 'b1', name: null },
  title: 'Ship it',
  description: null,
  doneMeans: null,
  status: 'needs_you',
  chat: { id: 'c1', kind: 'home', title: null },
  madeBy: null,
  question: null,
  closeNote: null,
  wait: null,
  links: [],
  version: 1,
  lastEventId: 'e1',
  othersLastEventId: 'e1',
  snoozedUntil: null,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1,
  closedAt: null,
  ...over
})

const openShow = (uid: string): RpcResponse => ({
  id: 'r',
  ok: true,
  result: {
    item: makeItem(uid, { waitingAsk: 'e1', lastEventId: 'e1' }),
    events: [askEvent('e1', 'Ship today?')]
  } satisfies BotItemShowRead
})

const answeredShow = (uid: string): RpcResponse => ({
  id: 'r',
  ok: true,
  result: {
    item: makeItem(uid, { status: 'working', lastEventId: 'e2', version: 2 }),
    events: [
      askEvent('e1', 'Ship today?'),
      event('e2', 'owner', { text: 'Yes', answers: 'e1', requestId: 'req-1' })
    ]
  } satisfies BotItemShowRead
})

const failedShow = (): RpcResponse => ({
  id: 'r',
  ok: false,
  error: { code: 'internal', message: 'transient' }
})

function makeFakeClient(handler: (method: string, params: unknown) => Promise<RpcResponse>) {
  let listener: ((payload: unknown) => void) | null = null
  const sendRequest = (method: string, params?: unknown) => handler(method, params)
  const subscribe = (_method: string, _params: unknown, onData: (payload: unknown) => void) => {
    listener = onData
    return () => {
      if (listener === onData) {
        listener = null
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing only the methods used by reads and event subscription
  const client = { sendRequest, subscribe } as unknown as RpcClient
  return {
    client,
    emit: (payload: unknown) => listener?.(payload)
  }
}

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  mockAppState.currentState = 'active'
  appStateListeners.clear()
  vi.useRealTimers()
})

function mountQuestion(args: {
  client: RpcClient
  hostKey: string
  botId: string
  uid: string
  questionId: string
}) {
  let latest: MobileBotQuestionLive | null = null
  function Probe(): null {
    latest = useMobileBotQuestion(args)
    return null
  }
  act(() => {
    renderer = create(createElement(Probe))
  })
  return {
    latest: () => latest!,
    unmount: () => {
      act(() => renderer?.unmount())
      renderer = undefined
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

it('polls relayed server questions on fallback interval and settles answers from another device', async () => {
  vi.useFakeTimers()
  const uid = 'item-relayed-1'
  let answered = false
  const stub = makeFakeClient(async () => (answered ? answeredShow(uid) : openShow(uid)))
  const hostKey = hostBotsKey('mac-1', 'runtime:server-1')

  const probe = mountQuestion({
    client: stub.client,
    hostKey,
    botId: 'b1',
    uid,
    questionId: 'e1'
  })
  act(() => stub.emit({ type: 'ready' }))
  await flushMicrotasks()
  expect(probe.latest().kind).toBe('open')

  // Another device answers on the relayed server; desktop botsChanged events are for the desktop
  // itself, so relayed questions ignore them and settle on the fallback poll instead.
  answered = true
  act(() =>
    stub.emit({
      type: 'botsChanged',
      botId: 'b1',
      kinds: ['items'],
      itemUids: { b1: [uid] }
    })
  )
  await flushMicrotasks()
  expect(probe.latest().kind).toBe('open')

  await act(async () => {
    await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS)
  })
  await flushMicrotasks()

  expect(probe.latest()).toMatchObject({
    kind: 'answered',
    answers: [{ key: 'e2', requestId: 'req-1', text: 'Yes', images: [] }]
  })
})

it('retries a failed notified refresh on the next fallback tick and settles', async () => {
  vi.useFakeTimers()
  const uid = 'item-fail-retry'
  const hostKey = hostBotsKey('mac-1')
  let nextReply: RpcResponse = openShow(uid)
  const stub = makeFakeClient(async () => nextReply)

  const probe = mountQuestion({
    client: stub.client,
    hostKey,
    botId: 'b1',
    uid,
    questionId: 'e1'
  })
  act(() => stub.emit({ type: 'ready' }))
  await flushMicrotasks()
  expect(probe.latest().kind).toBe('open')

  // Another device answers; the botsChanged refresh fails transiently.
  nextReply = failedShow()
  act(() =>
    stub.emit({
      type: 'botsChanged',
      botId: 'b1',
      kinds: ['items'],
      itemUids: { b1: [uid] }
    })
  )
  await flushMicrotasks()
  expect(probe.latest().kind).toBe('open')

  // Host recovers; fallback poll must retry and settle the answered state.
  nextReply = answeredShow(uid)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS)
  })
  await flushMicrotasks()

  expect(probe.latest()).toMatchObject({
    kind: 'answered',
    answers: [{ key: 'e2', requestId: 'req-1', text: 'Yes', images: [] }]
  })
})

it('still retries on fallback tick when an older read lands after a newer refresh failed', async () => {
  vi.useFakeTimers()
  const uid = 'item-older-lands-after-newer-fail'
  const hostKey = hostBotsKey('mac-1')
  let resolveFirst!: (res: RpcResponse) => void
  let phase: 'first' | 'fail' | 'answered' = 'first'
  const stub = makeFakeClient(() => {
    if (phase === 'first') {
      phase = 'fail'
      return new Promise<RpcResponse>((resolve) => {
        resolveFirst = resolve
      })
    }
    if (phase === 'fail') {
      phase = 'answered'
      return Promise.resolve(failedShow())
    }
    return Promise.resolve(answeredShow(uid))
  })

  const probe = mountQuestion({
    client: stub.client,
    hostKey,
    botId: 'b1',
    uid,
    questionId: 'e1'
  })
  act(() => stub.emit({ type: 'ready' }))
  await flushMicrotasks()

  // A newer concurrent read (e.g. from answering) fails while the initial read is still in flight.
  await rereadMobileBotQuestion(stub.client, hostKey, uid, ['e1'])

  // Older slow read lands with stale open state.
  resolveFirst(openShow(uid))
  await flushMicrotasks()
  expect(probe.latest().kind).toBe('open')

  // Because the newer ticket failed, fallback tick must still retry and settle.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS)
  })
  await flushMicrotasks()

  expect(probe.latest().kind).toBe('answered')
})

it('does not drop a botsChanged notice that arrives while a read is in flight', async () => {
  vi.useFakeTimers()
  const uid = 'item-inflight-notice'
  const hostKey = hostBotsKey('mac-1')
  let resolveFirst!: (res: RpcResponse) => void
  let first = true
  const stub = makeFakeClient(() => {
    if (first) {
      first = false
      return new Promise<RpcResponse>((resolve) => {
        resolveFirst = resolve
      })
    }
    return Promise.resolve(answeredShow(uid))
  })

  const probe = mountQuestion({
    client: stub.client,
    hostKey,
    botId: 'b1',
    uid,
    questionId: 'e1'
  })
  act(() => stub.emit({ type: 'ready' }))
  await flushMicrotasks()

  // Notice arrives before the in-flight read settles.
  act(() =>
    stub.emit({
      type: 'botsChanged',
      botId: 'b1',
      kinds: ['items'],
      itemUids: { b1: [uid] }
    })
  )

  // Resolving the stale first read immediately triggers the coalesced follow-up without waiting for the timer.
  resolveFirst(openShow(uid))
  await flushMicrotasks()
  await flushMicrotasks()

  expect(probe.latest()).toMatchObject({
    kind: 'answered',
    answers: [{ key: 'e2', requestId: 'req-1', text: 'Yes', images: [] }]
  })
})

it('scopes direct-host fallback retries to failed items while keeping full refreshes on reconnect, foreground, stream loss, and unscoped notices', async () => {
  vi.useFakeTimers()
  const hostKey = hostBotsKey('mac-scoped-retry')
  const uids = ['item-fail', 'item-healthy-1', 'item-healthy-2'] as const
  let failReply: RpcResponse = openShow('item-fail')
  const requested: string[] = []
  const stub = makeFakeClient(async (_method, params) => {
    const uid =
      typeof params === 'object' && params !== null && 'item' in params ? String(params.item) : ''
    requested.push(uid)
    if (uid === 'item-fail') {
      return failReply
    }
    return openShow(uid)
  })

  const states = new Map<string, MobileBotQuestionLive>()
  function Row({ uid }: { uid: string }): null {
    states.set(
      uid,
      useMobileBotQuestion({
        client: stub.client,
        hostKey,
        botId: 'b1',
        uid,
        questionId: 'e1'
      })
    )
    return null
  }
  act(() => {
    renderer = create(
      createElement(
        'root',
        null,
        uids.map((uid) => createElement(Row, { key: uid, uid }))
      )
    )
  })
  act(() => stub.emit({ type: 'ready' }))
  await flushMicrotasks()
  requested.length = 0

  // One item's notified refresh fails transiently while siblings stay healthy.
  failReply = failedShow()
  act(() =>
    stub.emit({
      type: 'botsChanged',
      botIds: ['b1'],
      kinds: ['items'],
      itemUids: { b1: ['item-fail'] }
    })
  )
  await flushMicrotasks()
  expect(requested).toEqual(['item-fail'])
  requested.length = 0

  // Two fallback ticks retry only the failed item; healthy siblings receive zero reloads.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS * 2)
  })
  await flushMicrotasks()
  expect(requested).toEqual(['item-fail', 'item-fail'])
  requested.length = 0

  // Recovery settles the failed item on the next tick without touching siblings.
  failReply = answeredShow('item-fail')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS)
  })
  await flushMicrotasks()
  expect(requested).toEqual(['item-fail'])
  expect(states.get('item-fail')).toMatchObject({ kind: 'answered' })
  requested.length = 0

  // Reconnect (replayed ready) still refreshes all remaining watched items.
  act(() => stub.emit({ type: 'ready' }))
  await flushMicrotasks()
  expect(requested).toEqual(['item-healthy-1', 'item-healthy-2'])
  requested.length = 0

  // Foreground resume still refreshes all remaining watched items.
  act(() => {
    setMockAppState('background')
    setMockAppState('active')
  })
  await flushMicrotasks()
  expect(requested).toEqual(['item-healthy-1', 'item-healthy-2'])
  requested.length = 0

  // Unscoped botsChanged from an older host still refreshes all remaining watched items.
  act(() => stub.emit({ type: 'botsChanged', botIds: ['b1'], kinds: ['items'] }))
  await flushMicrotasks()
  expect(requested).toEqual(['item-healthy-1', 'item-healthy-2'])
  requested.length = 0

  // Stream loss falls back to polling all remaining watched items.
  act(() => stub.emit({ type: 'end' }))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS)
  })
  await flushMicrotasks()
  expect(requested).toEqual(['item-healthy-1', 'item-healthy-2'])
})

it('does not queue a duplicate follow-up read or reload healthy siblings when an unlisted tick fires during an in-flight initial read', async () => {
  vi.useFakeTimers()
  const hostKey = hostBotsKey('mac-inflight-unlisted')
  let resolveSlow!: (res: RpcResponse) => void
  const requested: string[] = []
  const stub = makeFakeClient((_method, params) => {
    const uid =
      typeof params === 'object' && params !== null && 'item' in params ? String(params.item) : ''
    requested.push(uid)
    if (uid === 'item-slow' && requested.filter((id) => id === 'item-slow').length === 1) {
      return new Promise<RpcResponse>((resolve) => {
        resolveSlow = resolve
      })
    }
    return Promise.resolve(openShow(uid))
  })

  function Row({ uid }: { uid: string }): null {
    useMobileBotQuestion({
      client: stub.client,
      hostKey,
      botId: 'b1',
      uid,
      questionId: 'e1'
    })
    return null
  }
  act(() => {
    renderer = create(
      createElement(
        'root',
        null,
        ['item-slow', 'item-ready'].map((uid) => createElement(Row, { key: uid, uid }))
      )
    )
  })
  act(() => stub.emit({ type: 'ready' }))
  await flushMicrotasks()
  expect(requested).toEqual(['item-slow', 'item-ready'])
  requested.length = 0

  // Fallback tick fires while item-slow's first read is still in flight.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS)
  })
  await flushMicrotasks()
  expect(requested).toEqual([])

  // When item-slow finishes, it must not trigger a redundant queued follow-up read.
  resolveSlow(openShow('item-slow'))
  await flushMicrotasks()
  expect(requested).toEqual([])
})
