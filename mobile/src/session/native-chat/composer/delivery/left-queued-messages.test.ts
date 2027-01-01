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
