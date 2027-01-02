import { afterEach, expect, it, vi } from 'vitest'
import { startLeftQueuedMessagesDrain } from '../../../../home/use-left-queued-messages'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../../../../device-store/device-store-value-codec'
import type { PageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import { structuredSessionOperationId } from '../../agent-session/structured-session-operation-id'
import { sendLeftQueuedMessages } from './left-queued-messages'

afterEach(() => {
  vi.useRealTimers()
})

const ROW = 'draft:chat:wt:'

function phone(chatDrafts: Record<string, unknown>) {
  const rows = new Map([[ROW, encodeDeviceStoreValue({ chatDrafts })]])
  const store: PageDeviceStore = {
    available: () => true,
    read: async (_table, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(key) ?? null)
    }),
    write: async (_table, ops) => {
      ops.forEach(({ key, value }) => (value === null ? rows.delete(key) : rows.set(key, value)))
      return { written: true }
    }
  }
  return {
    store,
    saved: () => decodeDeviceStoreValue(rows.get(ROW)!),
    save: (drafts: Record<string, unknown>) =>
      void rows.set(ROW, encodeDeviceStoreValue({ chatDrafts: drafts }))
  }
}

// Takes each message id once, as a computer does; `answers` false is a reply lost on the way back.
function computer() {
  const taken: string[] = []
  const host = { answers: true, taken, onAsked: () => {} }
  const reply = (method: string, params: unknown): unknown => {
    switch (method) {
      case 'session.tabs.list':
        host.onAsked()
        return { tabs: [{ type: 'agent-session', id: 'open', sessionId: 'open' }] }
      case 'agentSession.history':
        return { ok: true, page: { fence: 3 } }
      case 'agentSession.send': {
        const wire = JSON.stringify(params)
        const id = /"clientOperationId":"([^"]+)"/.exec(wire)?.[1]
        const words = `${id} ${/"text":"([^"]+)"/.exec(wire)?.[1]}`
        if (!taken.includes(words)) {
          taken.push(words)
        }
        return { ok: true, value: { clientMessageId: id, submission: { clientMessageId: id } } }
      }
      default:
        return {}
    }
  }
  const client = {
    getState: () => 'connected',
    sendRequest: async (method: string, params: unknown) => {
      const result = reply(method, params)
      if (method === 'agentSession.send' && !host.answers) {
        throw Object.assign(new Error('lost'), { rpcDeliveryUnknown: true })
      }
      return { id: '1', ok: true, result, _meta: { runtimeId: 'r' } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fixture with the calls this send makes.
  return { host, client: client as unknown as RpcClient }
}

it('sends a message left in a chat once, in order, and leaves the rest of the row alone', async () => {
  const queued = (text: string, more = {}) => ({
    text,
    skills: [],
    skillOrigin: null,
    images: [],
    files: [],
    clientMessageId: structuredSessionOperationId(),
    ...more
  })
  const draft = { text: '', skills: [], images: [], files: [], inFlight: [] }
  const [first, second, stuck] = [
    queued('first'),
    queued('second'),
    queued('no', { paused: 'edit' })
  ]
  const { store, saved, save } = phone({
    open: {
      ...draft,
      sessionId: 'open',
      text: 'typed',
      queued: [first, second, stuck, queued('behind')]
    },
    closed: { ...draft, sessionId: 'closed', queued: [queued('tab is gone')] }
  })
  const before = saved()
  const { client, host } = computer()
  const send = (sent: Set<string>, mayTidy: boolean) =>
    sendLeftQueuedMessages({
      client,
      store,
      workspaces: [{ worktreeId: 'wt', botChat: false }],
      sent,
      mayTidy: () => mayTidy
    })
  const both = [`${first.clientMessageId} first`, `${second.clientMessageId} second`]

  // A lost answer, then the chat's own page over Home: the computer has the words, the row still does too.
  host.answers = false
  await send(new Set(), true)
  host.answers = true
  await send(new Set(), false)
  expect(host.taken).toEqual(both)
  expect(saved()).toEqual(before)

  await send(new Set(), true)
  expect(host.taken).toEqual(both)
  expect(saved()).toMatchObject({
    chatDrafts: {
      open: { text: 'typed', queued: [{ text: 'no' }, { text: 'behind' }] },
      closed: { queued: [{ text: 'tab is gone' }] }
    }
  })

  // Deleted in its chat while Home was still asking the computer.
  save({ open: { ...draft, sessionId: 'open', queued: [queued('deleted')] } })
  host.onAsked = () => save({})
  await send(new Set(), true)
  expect(host.taken).toEqual(both)
})

function queuedFixture(text: string) {
  return {
    text,
    skills: [],
    skillOrigin: null,
    images: [],
    files: [],
    clientMessageId: structuredSessionOperationId()
  }
}

it('reports retry only for transient failures and isolates sibling chats', async () => {
  const draft = { text: '', skills: [], images: [], files: [], inFlight: [] }
  const first = queuedFixture('chat-a')
  const second = queuedFixture('chat-b')
  const { store, saved } = phone({
    a: { ...draft, sessionId: 'a', queued: [first] },
    b: { ...draft, sessionId: 'b', queued: [second] }
  })
  const taken: string[] = []
  let failTabs = true
  let failChatAHistory = true
  let refuseChatB = false
  let failStoreRead = false
  const wrappedStore: PageDeviceStore = {
    ...store,
    read: async (table, keys) =>
      failStoreRead ? { status: 'unavailable' } : store.read(table, keys)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sending reads only these members.
  const client = {
    getState: () => 'connected',
    sendRequest: async (method: string, params: unknown) => {
      if (method === 'session.tabs.list') {
        if (failTabs) {
          throw new Error('temporary network blip')
        }
        return {
          id: '1',
          ok: true,
          result: {
            tabs: [
              { type: 'agent-session', id: 'a', sessionId: 'a' },
              { type: 'agent-session', id: 'b', sessionId: 'b' }
            ]
          },
          _meta: { runtimeId: 'r' }
        }
      }
      if (method === 'agentSession.history') {
        const wire = JSON.stringify(params)
        if (wire.includes('"sessionId":"a"') && failChatAHistory) {
          return { id: '1', ok: true, result: { ok: true, page: {} }, _meta: { runtimeId: 'r' } }
        }
        return {
          id: '1',
          ok: true,
          result: { ok: true, page: { fence: 3 } },
          _meta: { runtimeId: 'r' }
        }
      }
      if (method === 'agentSession.send') {
        const wire = JSON.stringify(params)
        const id = /"clientOperationId":"([^"]+)"/.exec(wire)?.[1]
        const text = /"text":"([^"]+)"/.exec(wire)?.[1]
        if (refuseChatB && text === 'chat-b') {
          return {
            id: '1',
            ok: true,
            result: {
              ok: false,
              refusal: { code: 'agent_session_operation_invalid', message: 'refused' }
            },
            _meta: { runtimeId: 'r' }
          }
        }
        taken.push(`${id} ${text}`)
        return {
          id: '1',
          ok: true,
          result: { ok: true, value: { clientMessageId: id, submission: { clientMessageId: id } } },
          _meta: { runtimeId: 'r' }
        }
      }
      return { id: '1', ok: true, result: {}, _meta: { runtimeId: 'r' } }
    }
  } as unknown as RpcClient
  const sent = new Set<string>()
  const run = () =>
    sendLeftQueuedMessages({
      client,
      store: wrappedStore,
      workspaces: [{ worktreeId: 'wt', botChat: false }],
      sent,
      mayTidy: () => true
    })

  // Store read failure requests retry without touching RPC.
  failStoreRead = true
  expect(await run()).toEqual({ retry: true })
  failStoreRead = false

  // session.tabs.list failure requests retry.
  expect(await run()).toEqual({ retry: true })
  expect(taken).toEqual([])

  // Missing fence on chat a still delivers and tidies sibling chat b, while requesting retry for chat a.
  failTabs = false
  expect(await run()).toEqual({ retry: true })
  expect(taken).toEqual([`${second.clientMessageId} chat-b`])
  expect(saved()).toMatchObject({
    chatDrafts: { a: { queued: [{ text: 'chat-a' }] }, b: { queued: [] } }
  })

  // Once chat a recovers, retry succeeds and stops.
  failChatAHistory = false
  expect(await run()).toEqual({ retry: false })
  expect(taken).toEqual([`${second.clientMessageId} chat-b`, `${first.clientMessageId} chat-a`])

  // Explicit refusal does not request retry.
  const { store: refusedStore } = phone({
    b: { ...draft, sessionId: 'b', queued: [queuedFixture('chat-b')] }
  })
  refuseChatB = true
  expect(
    await sendLeftQueuedMessages({
      client,
      store: refusedStore,
      workspaces: [{ worktreeId: 'wt', botChat: false }],
      sent: new Set(),
      mayTidy: () => true
    })
  ).toEqual({ retry: false })
})

it('retries only failed hosts with bounded backoff and cancels on cleanup or disconnect', async () => {
  vi.useFakeTimers()
  const { store } = phone({})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drainHost is replaced, so nothing calls it.
  const fakeClient = {} as RpcClient
  let connected = [
    { hostId: 'a', client: fakeClient, workspaces: [{ worktreeId: 'wa', botChat: false }] },
    { hostId: 'b', client: fakeClient, workspaces: [{ worktreeId: 'wb', botChat: false }] }
  ]
  const calls: string[] = []
  let failHostA = 2
  const stop = startLeftQueuedMessagesDrain({
    getLatest: () => ({ connected, focused: true }),
    sent: new Set(),
    running: { current: Promise.resolve() },
    initialDelayMs: 0,
    retryDelaysMs: [100, 200],
    getStore: () => store,
    drainHost: async ({ workspaces }) => {
      const id = workspaces[0]!.worktreeId
      calls.push(id)
      if (id === 'wa' && failHostA > 0) {
        failHostA -= 1
        return { retry: true }
      }
      return { retry: false }
    }
  })

  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toEqual(['wa', 'wb'])

  // First retry hits only failed host 'wa'.
  await vi.advanceTimersByTimeAsync(100)
  expect(calls).toEqual(['wa', 'wb', 'wa'])

  // Second retry succeeds and schedules no further polls.
  await vi.advanceTimersByTimeAsync(200)
  expect(calls).toEqual(['wa', 'wb', 'wa', 'wa'])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(calls).toEqual(['wa', 'wb', 'wa', 'wa'])
  stop()

  // Cleanup cancels pending retry timers and disconnect skips the host.
  const callsAfter = calls.length
  const stop2 = startLeftQueuedMessagesDrain({
    getLatest: () => ({ connected, focused: true }),
    sent: new Set(),
    running: { current: Promise.resolve() },
    initialDelayMs: 0,
    retryDelaysMs: [100, 200],
    getStore: () => store,
    drainHost: async ({ workspaces }) => {
      calls.push(workspaces[0]!.worktreeId)
      return { retry: workspaces[0]!.worktreeId === 'wa' }
    }
  })
  await vi.advanceTimersByTimeAsync(0)
  connected = connected.filter(({ hostId }) => hostId !== 'a')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(calls.slice(callsAfter)).toEqual(['wa', 'wb'])
  stop2()
})

it('skips settled refusals without jumping queue order while still retrying unsettled failures on backoff', async () => {
  vi.useFakeTimers()
  const draft = { text: '', skills: [], images: [], files: [], inFlight: [] }
  const keyA = 'draft:chat:wt-a:'
  const keyB = 'draft:chat:wt-b:'
  const rows = new Map<string, string>([
    [
      keyA,
      encodeDeviceStoreValue({
        chatDrafts: {
          refusedA: {
            ...draft,
            sessionId: 'refused-a',
            queued: [queuedFixture('ok-1'), queuedFixture('refused-a'), queuedFixture('behind-a')]
          },
          pendingA: { ...draft, sessionId: 'pending-a', queued: [queuedFixture('pending-a')] },
          retryA: { ...draft, sessionId: 'retry-a', queued: [queuedFixture('retry-a')] }
        }
      })
    ],
    [
      keyB,
      encodeDeviceStoreValue({
        chatDrafts: {
          refusedB: {
            ...draft,
            sessionId: 'refused-b',
            queued: [queuedFixture('refused-b'), queuedFixture('behind-b')]
          },
          emptyB: {
            ...draft,
            sessionId: 'empty-b',
            queued: [queuedFixture(''), queuedFixture('behind-empty')]
          }
        }
      })
    ]
  ])
  const store: PageDeviceStore = {
    available: () => true,
    read: async (_table, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(key) ?? null)
    }),
    write: async (_table, ops) => {
      ops.forEach(({ key, value }) => (value === null ? rows.delete(key) : rows.set(key, value)))
      return { written: true }
    }
  }
  const sendAttempts: string[] = []
  let failPendingAOnce = true
  let loseRetryAOnce = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements only the RPC calls left-queued drain makes.
  const client = {
    getState: () => 'connected',
    sendRequest: async (method: string, params: unknown) => {
      const wire = JSON.stringify(params)
      if (method === 'session.tabs.list') {
        const tabs = wire.includes('"id:wt-a"')
          ? [
              { type: 'agent-session', id: 'refused-a', sessionId: 'refused-a' },
              { type: 'agent-session', id: 'pending-a', sessionId: 'pending-a' },
              { type: 'agent-session', id: 'retry-a', sessionId: 'retry-a' }
            ]
          : [
              { type: 'agent-session', id: 'refused-b', sessionId: 'refused-b' },
              { type: 'agent-session', id: 'empty-b', sessionId: 'empty-b' }
            ]
        return { id: '1', ok: true, result: { tabs }, _meta: { runtimeId: 'r' } }
      }
      if (method === 'agentSession.history') {
        return {
          id: '1',
          ok: true,
          result: { ok: true, page: { fence: 3 } },
          _meta: { runtimeId: 'r' }
        }
      }
      if (method === 'agentSession.send') {
        const id = /"clientOperationId":"([^"]+)"/.exec(wire)?.[1] ?? ''
        const text = /"text":"([^"]+)"/.exec(wire)?.[1] ?? ''
        sendAttempts.push(text)
        if (text === 'pending-a' && failPendingAOnce) {
          failPendingAOnce = false
          return {
            id: '1',
            ok: true,
            result: {
              ok: false,
              refusal: { code: 'agent_session_ownership_unknown', message: 'reconciling' }
            },
            _meta: { runtimeId: 'r' }
          }
        }
        if (text === 'retry-a' && loseRetryAOnce) {
          loseRetryAOnce = false
          throw markRpcDeliveryUnknown(new Error('lost'))
        }
        if (text === 'refused-a' || text === 'refused-b') {
          return {
            id: '1',
            ok: true,
            result: {
              ok: false,
              refusal: { code: 'agent_session_operation_invalid', message: 'refused' }
            },
            _meta: { runtimeId: 'r' }
          }
        }
        return {
          id: '1',
          ok: true,
          result: { ok: true, value: { clientMessageId: id, submission: { clientMessageId: id } } },
          _meta: { runtimeId: 'r' }
        }
      }
      return { id: '1', ok: true, result: {}, _meta: { runtimeId: 'r' } }
    }
  } as unknown as RpcClient

  const stop = startLeftQueuedMessagesDrain({
    getLatest: () => ({
      connected: [
        {
          hostId: 'h',
          client,
          workspaces: [
            { worktreeId: 'wt-a', botChat: false },
            { worktreeId: 'wt-b', botChat: false }
          ]
        }
      ],
      focused: true
    }),
    sent: new Set(),
    running: { current: Promise.resolve() },
    initialDelayMs: 0,
    retryDelaysMs: [100, 200],
    getStore: () => store
  })

  await vi.advanceTimersByTimeAsync(0)
  expect(sendAttempts).toEqual(['ok-1', 'refused-a', 'pending-a', 'retry-a', 'refused-b'])

  // Backoff retry delivers both the transient send and the pending-admission refusal without resending settled refusals or jumping ahead.
  await vi.advanceTimersByTimeAsync(100)
  expect(sendAttempts).toEqual([
    'ok-1',
    'refused-a',
    'pending-a',
    'retry-a',
    'refused-b',
    'pending-a',
    'retry-a'
  ])

  await vi.advanceTimersByTimeAsync(10_000)
  expect(sendAttempts).toEqual([
    'ok-1',
    'refused-a',
    'pending-a',
    'retry-a',
    'refused-b',
    'pending-a',
    'retry-a'
  ])

  expect(decodeDeviceStoreValue(rows.get(keyA)!)).toMatchObject({
    chatDrafts: {
      refusedA: { queued: [{ text: 'refused-a' }, { text: 'behind-a' }] },
      pendingA: { queued: [] },
      retryA: { queued: [] }
    }
  })
  expect(decodeDeviceStoreValue(rows.get(keyB)!)).toMatchObject({
    chatDrafts: {
      refusedB: { queued: [{ text: 'refused-b' }, { text: 'behind-b' }] },
      emptyB: { queued: [{ text: '' }, { text: 'behind-empty' }] }
    }
  })
  stop()
})
