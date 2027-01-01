import { markRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import { expect, it } from 'vitest'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../../../../device-store/device-store-value-codec'
import type { PageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { structuredSessionOperationId } from '../../agent-session/structured-session-operation-id'
import { sendLeftQueuedMessages } from './left-queued-messages'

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

it('reports whether a transient failure requires a retry', async () => {
  const queued = (text: string) => ({
    text,
    skills: [],
    skillOrigin: null,
    images: [],
    files: [],
    clientMessageId: structuredSessionOperationId()
  })
  const draft = { text: '', skills: [], images: [], files: [], inFlight: [] }
  const msg = queued('retry me')
  const { store, save } = phone({ open: { ...draft, sessionId: 'open', queued: [msg] } })
  const { client, host } = computer()

  // 1. Draft store read fails -> retry
  const failingStore: PageDeviceStore = {
    available: () => true,
    read: async () => ({ status: 'unavailable' }),
    write: async () => ({ written: false })
  }
  await expect(
    sendLeftQueuedMessages({
      client,
      store: failingStore,
      workspaces: [{ worktreeId: 'wt', botChat: false }],
      sent: new Set(),
      mayTidy: () => true
    })
  ).resolves.toBe(true)

  // 2. session.tabs.list throws -> retry
  const tabsFailClient = {
    getState: () => 'connected',
    sendRequest: async (method: string) => {
      if (method === 'session.tabs.list') {
        throw new Error('transient tabs error')
      }
      return { id: '1', ok: true, result: {}, _meta: { runtimeId: 'r' } }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture matching RpcClient methods used here.
  } as unknown as RpcClient
  await expect(
    sendLeftQueuedMessages({
      client: tabsFailClient,
      store,
      workspaces: [{ worktreeId: 'wt', botChat: false }],
      sent: new Set(),
      mayTidy: () => true
    })
  ).resolves.toBe(true)

  // 3. agentSession.history returns no fence -> retry
  const noFenceClient = {
    getState: () => 'connected',
    sendRequest: async (method: string) => {
      if (method === 'session.tabs.list') {
        return {
          id: '1',
          ok: true,
          result: { tabs: [{ type: 'agent-session', id: 'open', sessionId: 'open' }] },
          _meta: { runtimeId: 'r' }
        }
      }
      if (method === 'agentSession.history') {
        return { id: '1', ok: true, result: { ok: true, page: {} }, _meta: { runtimeId: 'r' } }
      }
      return { id: '1', ok: true, result: {}, _meta: { runtimeId: 'r' } }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture matching RpcClient methods used here.
  } as unknown as RpcClient
  await expect(
    sendLeftQueuedMessages({
      client: noFenceClient,
      store,
      workspaces: [{ worktreeId: 'wt', botChat: false }],
      sent: new Set(),
      mayTidy: () => true
    })
  ).resolves.toBe(true)

  // 4. agentSession.send returns ambiguous/unknown delivery -> retry
  const unknownClient = {
    getState: () => 'connected',
    sendRequest: async (method: string, params: unknown) => {
      if (method === 'agentSession.send') {
        throw markRpcDeliveryUnknown(new Error('lost'))
      }
      return client.sendRequest(method, params)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture matching RpcClient methods used here.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture matching RpcClient methods used here.
  } as unknown as RpcClient
  await expect(
    sendLeftQueuedMessages({
      client: unknownClient,
      store,
      workspaces: [{ worktreeId: 'wt', botChat: false }],
      sent: new Set(),
      mayTidy: () => true
    })
  ).resolves.toBe(true)

  // 5. Succeeds on next attempt -> no retry
  host.answers = true
  await expect(
    sendLeftQueuedMessages({
      client,
      store,
      workspaces: [{ worktreeId: 'wt', botChat: false }],
      sent: new Set(),
      mayTidy: () => true
    })
  ).resolves.toBe(false)

  // 6. Permanent refusal (rejected) -> no retry
  save({ open: { ...draft, sessionId: 'open', queued: [queued('too large')] } })
  const rejectedClient = {
    getState: () => 'connected',
    sendRequest: async (method: string) => {
      if (method === 'session.tabs.list') {
        return {
          id: '1',
          ok: true,
          result: { tabs: [{ type: 'agent-session', id: 'open', sessionId: 'open' }] },
          _meta: { runtimeId: 'r' }
        }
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
        return {
          id: '1',
          ok: true,
          result: {
            ok: false,
            refusal: { code: 'agent_session_operation_invalid', message: 'rejected permanently' }
          },
          _meta: { runtimeId: 'r' }
        }
      }
      return { id: '1', ok: true, result: {}, _meta: { runtimeId: 'r' } }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture matching RpcClient methods used here.
  } as unknown as RpcClient
  await expect(
    sendLeftQueuedMessages({
      client: rejectedClient,
      store,
      workspaces: [{ worktreeId: 'wt', botChat: false }],
      sent: new Set(),
      mayTidy: () => true
    })
  ).resolves.toBe(false)
})
