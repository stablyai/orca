import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotItemShowRead } from '../../../../../../src/shared/bots/bot-item-schema'
import type { BotItem, BotItemEvent } from '../../../../../../src/shared/bots/bot-items'
import { hostBotsKey } from '../../../../bots/host-bots-read'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../../transport/rpc/rpc-wire-types'
import { HOST_REFRESH_FALLBACK_MS } from '../../../../worktree/execution-hosts/host-worktree-refresh'
import {
  rereadMobileBotQuestion,
  useMobileBotQuestion,
  type MobileBotQuestionLive
} from './mobile-bot-question-reads'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))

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
