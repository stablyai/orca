// Guards STA-33553, STA-33554 (#79391), and STA-33618: zero direct-host fallback RPCs, scoped direct-host retries, no stacked relayed polls, zero unchanged-poll re-renders.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotItemShowRead } from '../../../../../../src/shared/bots/bot-item-schema'
import type { BotItem, BotItemEvent } from '../../../../../../src/shared/bots/items/bot-items'
import {
  countIo,
  expectIoAtScale
} from '../../../../../../src/shared/testing/operation-count.test-support'
import { hostBotsKey } from '../../../../bots/core/host-bots-read'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { HOST_REFRESH_FALLBACK_MS } from '../../../../worktree/execution-hosts/host-worktree-refresh'
import {
  rereadMobileBotQuestion,
  useMobileBotQuestion,
  type MobileBotQuestionLive
} from './mobile-bot-question-reads'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))

const askEvent = (id: string, prompt: string): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'bot', botId: 'b1', chatId: 'c1' },
  data: {
    text: prompt,
    ask: { questions: [{ prompt, options: [{ label: 'Yes' }, { label: 'No' }] }] }
  },
  at: 1
})

const openPayload = (uid: string): BotItemShowRead => ({
  item: {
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
    waitingAsk: 'e1'
  } satisfies BotItem,
  events: [askEvent('e1', 'Ship today?')]
})

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function wireAutoOpenShow(client: FakeRpcClient): void {
  const baseRequest = client.sendRequest.bind(client)
  client.sendRequest = (method, params, options) => {
    const promise = baseRequest(method, params, options)
    const pending = client.requests.at(-1)
    const uid =
      typeof params === 'object' && params !== null && 'item' in params ? String(params.item) : ''
    pending?.resolve(rpcSuccess(`rpc-${client.requests.length}`, openPayload(uid)))
    return promise
  }
}

function mountRows(args: {
  client: FakeRpcClient
  hostKey: string
  uids: readonly string[]
  onRender?: () => void
}) {
  const states = new Map<string, MobileBotQuestionLive>()
  function Row({ uid }: { uid: string }): null {
    args.onRender?.()
    states.set(
      uid,
      useMobileBotQuestion({
        client: args.client,
        hostKey: args.hostKey,
        botId: 'b1',
        uid,
        questionId: 'e1'
      })
    )
    return null
  }
  function Tree(): React.JSX.Element {
    return createElement(
      'root',
      null,
      args.uids.map((uid) => createElement(Row, { key: uid, uid }))
    )
  }
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(createElement(Tree))
  })
  return {
    states,
    unmount: () => {
      act(() => renderer.unmount())
    }
  }
}

describe('phone bot question refresh operation-count contracts (STA-33553 / STA-33554)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('performs zero fallback RPCs on a healthy direct host at N and 10N open questions', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] })
    const io = countIo()
    let run = 0
    try {
      await expectIoAtScale(
        async (size) => {
          run += 1
          const client = createFakeRpcClient()
          wireAutoOpenShow(client)
          const hostKey = hostBotsKey(`mac-healthy-${run}`)
          const uids = Array.from({ length: size }, (_, i) => `item-h-${run}-${i}`)
          const mounted = mountRows({ client, hostKey, uids })
          const stream = client.streams.find((s) => s.method === 'runtime.clientEvents.subscribe')
          act(() => stream?.emit({ type: 'ready' }))
          await flushMicrotasks()
          io.spy('rpc', client, 'sendRequest')
          return { ...mounted, client }
        },
        async () => {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS * 3)
          })
          await flushMicrotasks()
        },
        {
          n: 3,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: ({ unmount }) => unmount()
        }
      )
    } finally {
      io.restore()
    }
  })

  it('performs zero fallback retries when an older read fails after a newer read already landed', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] })
    const io = countIo()
    try {
      const client = createFakeRpcClient()
      const hostKey = hostBotsKey('mac-stale-fail')
      const uid = 'item-stale-fail'
      const mounted = mountRows({ client, hostKey, uids: [uid] })
      const stream = client.streams.find((s) => s.method === 'runtime.clientEvents.subscribe')
      act(() => stream?.emit({ type: 'ready' }))
      await flushMicrotasks()

      const slowFirst = client.requests[0]!
      // Newer read starts and succeeds before the older read fails.
      const newerPromise = rereadMobileBotQuestion(client, hostKey, uid, ['e1'])
      const newerReq = client.requests[1]!
      newerReq.resolve(rpcSuccess('rpc-2', openPayload(uid)))
      await act(async () => {
        await newerPromise
      })
      // Older read fails late.
      slowFirst.resolve({
        id: 'rpc-1',
        ok: false,
        error: { code: 'internal', message: 'late-fail' }
      })
      await flushMicrotasks()

      io.spy('rpc', client, 'sendRequest')
      const before = io.read()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS * 3)
      })
      await flushMicrotasks()
      expect(io.delta(before)).toEqual({ fs: 0, rpc: 0, sql: 0 })
      mounted.unmount()
    } finally {
      io.restore()
    }
  })

  it('never stacks concurrent RPCs while relayed server polls are stalled at N and 10N open questions', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] })
    const io = countIo()
    let run = 0
    try {
      await expectIoAtScale(
        async (size) => {
          run += 1
          const client = createFakeRpcClient()
          const hostKey = hostBotsKey(`mac-stalled-${run}`, 'runtime:server-1')
          const uids = Array.from({ length: size }, (_, i) => `item-s-${run}-${i}`)
          const mounted = mountRows({ client, hostKey, uids })
          const stream = client.streams.find((s) => s.method === 'runtime.clientEvents.subscribe')
          act(() => stream?.emit({ type: 'ready' }))
          await flushMicrotasks()
          io.spy('rpc', client, 'sendRequest')
          return { ...mounted, client }
        },
        async () => {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS * 5)
          })
          await flushMicrotasks()
        },
        {
          n: 3,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: ({ unmount }) => unmount()
        }
      )
    } finally {
      io.restore()
    }
  })

  it('skips row re-renders and preserves first-read state across unchanged relayed server polls', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] })
    const client = createFakeRpcClient()
    wireAutoOpenShow(client)
    const hostKey = hostBotsKey('mac-steady', 'runtime:server-2')
    let renders = 0
    const mounted = mountRows({
      client,
      hostKey,
      uids: ['item-steady'],
      onRender: () => {
        renders += 1
      }
    })
    const stream = client.streams.find((s) => s.method === 'runtime.clientEvents.subscribe')
    act(() => stream?.emit({ type: 'ready' }))
    await flushMicrotasks()
    renders = 0

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS * 3)
    })
    await flushMicrotasks()
    expect(client.requests).toHaveLength(4)
    expect(renders).toBe(0)
    expect(mounted.states.get('item-steady')?.first).toBe(true)
    mounted.unmount()
  })

  it('retries only failed items on direct-host fallback ticks at N and 10N open questions (STA-33618)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] })
    const io = countIo()
    let run = 0
    try {
      await expectIoAtScale(
        async (size) => {
          run += 1
          const client = createFakeRpcClient()
          const hostKey = hostBotsKey(`mac-one-failed-${run}`)
          const uids = Array.from({ length: size }, (_, i) => `item-f-${run}-${i}`)
          const failingUid = uids[0]!
          let failFirst = false
          const retriedUids: string[] = []
          const baseRequest = client.sendRequest.bind(client)
          client.sendRequest = (method, params, options) => {
            const promise = baseRequest(method, params, options)
            const pending = client.requests.at(-1)
            const uid =
              typeof params === 'object' && params !== null && 'item' in params
                ? String(params.item)
                : ''
            if (failFirst) {
              retriedUids.push(uid)
            }
            if (failFirst && uid === failingUid) {
              pending?.resolve({
                id: `rpc-${client.requests.length}`,
                ok: false,
                error: { code: 'internal', message: 'transient' }
              })
            } else {
              pending?.resolve(rpcSuccess(`rpc-${client.requests.length}`, openPayload(uid)))
            }
            return promise
          }

          const mounted = mountRows({ client, hostKey, uids })
          const stream = client.streams.find((s) => s.method === 'runtime.clientEvents.subscribe')
          act(() => stream?.emit({ type: 'ready' }))
          await flushMicrotasks()

          // Trigger one transient failure on item #1 via botsChanged.
          failFirst = true
          act(() =>
            stream?.emit({
              type: 'botsChanged',
              botIds: ['b1'],
              kinds: ['items'],
              itemUids: { b1: [failingUid] }
            })
          )
          await flushMicrotasks()
          retriedUids.length = 0

          io.spy('rpc', client, 'sendRequest')
          return { ...mounted, failingUid, retriedUids }
        },
        async ({ failingUid, retriedUids }) => {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(HOST_REFRESH_FALLBACK_MS * 3)
          })
          await flushMicrotasks()
          expect(retriedUids).toEqual([failingUid, failingUid, failingUid])
        },
        {
          n: 2,
          ceiling: { fs: 0, rpc: 3, sql: 0 },
          io,
          cleanup: ({ unmount }) => unmount()
        }
      )
    } finally {
      io.restore()
    }
  })
})
