import { hashKey } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage } from '../../../../src/shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { DeviceStore } from '../../device-store/device-store-contract'
import { decodeDeviceStoreValue } from '../../device-store/device-store-value-codec'
import { orcaQueryStoreKey } from '../../device-store/query-storage'
import type { HostProfile } from '../../host-catalog/host-profile'
import { homeWorktreeCountsKey } from '../../host-screen/catalog/host-list-queries'
import { publishPageDeviceStore } from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import { encodeStoredChatTranscript } from '../../session/native-chat/transcript/persistence/mobile-native-chat-transcript-encode'
import {
  chatTranscriptStoreKey,
  readStoredChatTranscript,
  storedTabChatTranscriptIdentity,
  type StoredStructuredChatTranscript
} from '../../session/native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { sessionTabsKey } from '../../session/tabs/mobile-session-last-tabs'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { MobileRelayRpcSession } from '../../transport/relay/mobile-relay-rpc-session-contract'
import { pairingRelay } from '../../test-support/pairing-relay-fixture'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { deriveHostFingerprint } from '../payload-identity/push-host-fingerprint'
import { syncPushNotificationInBackground } from './push-background-sync'

const mocks = vi.hoisted(() => {
  const hosts: HostProfile[] = []
  const sendRequest = vi.fn<MobileRelayRpcSession['sendRequest']>()
  const connectSession = vi.fn(() => ({
    sendRequest,
    getState: () => 'connected',
    onStateChange: () => () => {},
    close: () => {}
  }))
  const rows = new Map<string, string | null>()
  const openStore = vi.fn(async () => 'ready' as const)
  const store: Pick<DeviceStore, 'open' | 'read' | 'write'> = {
    open: openStore,
    read: async (hostId, table, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(`${hostId}\0${table}\0${key}`) ?? null)
    }),
    write: async (hostId, table, ops) => {
      for (const op of ops) {
        rows.set(`${hostId}\0${table}\0${op.key}`, op.value)
      }
      return { written: true }
    }
  }
  return { hosts, sendRequest, connectSession, rows, store, openStore, state: 'background' }
})

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    get currentState() {
      return mocks.state
    },
    addEventListener: () => ({ remove: () => {} })
  }
}))

vi.mock('../../device-store/device-store', () => ({
  processDeviceStore: () => mocks.store
}))

vi.mock('../../host-catalog/host-store', () => ({
  loadHosts: async () => mocks.hosts
}))

vi.mock('../../host-catalog/host-user-disconnect', () => ({
  isHostUserDisconnected: () => false
}))

vi.mock('../../host-credentials/mobile-relay-credential-bundle', () => ({
  readMobileRelayCredentialBundle: async () => ({
    current: { token: 'resume-tok', version: 1 }
  })
}))

vi.mock('../../transport/encryption/mobile-device-key-auth-session', () => ({
  prepareMobileDeviceKeyAuthSession: () => undefined
}))

vi.mock('../../transport/relay/mobile-relay-rpc-session', () => ({
  connectMobileRelayRpcSession: mocks.connectSession
}))

vi.mock('../../worktree/catalog/home-host-worktree-fetch', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../worktree/catalog/home-host-worktree-fetch')>()
  return {
    ...actual,
    homeWorktreeCountsQuery: {
      ...actual.homeWorktreeCountsQuery,
      fetch: async () => ({ totalWorktrees: 2, activeCount: 1, agents: [] })
    }
  }
})

let hostCounter = 0
let historyItemsOverride: AgentJournalRenderItem[] | null = null

const tab: MobileSessionTab = {
  type: 'agent-session',
  id: 'tab-1',
  sessionId: 'sess-1',
  agent: 'test-agent',
  title: 'Chat',
  isActive: true
}

function registerHost() {
  const hostId = `host-${++hostCounter}`
  const publicKeyB64 = btoa(String.fromCharCode(hostCounter).repeat(32))
  mocks.hosts.splice(0, mocks.hosts.length, {
    id: hostId,
    name: hostId,
    endpoint: 'wss://relay.example.test',
    deviceToken: 'fixture',
    publicKeyB64,
    lastConnected: 1_000,
    relay: pairingRelay()
  })
  publishPageDeviceStore({
    available: () => true,
    read: (table, keys) => mocks.store.read(hostId, table, keys),
    write: (table, ops) => mocks.store.write(hostId, table, ops)
  })

  mocks.sendRequest.mockClear()
  mocks.sendRequest.mockImplementation(async (method) => {
    if (method === 'session.tabs.list') {
      return { id: 'tabs', ok: true, result: { tabs: [tab], publicationEpoch: 'pub-1' } }
    }
    if (method === 'agentSession.history') {
      return historyReply()
    }
    throw new Error(method)
  })
  const payload = {
    kind: 'alert' as const,
    hostFingerprint: deriveHostFingerprint(publicKeyB64)!,
    worktreeId: 'wt-1',
    paneKey: chatPaneKey('sess-1')
  }
  const identity = storedTabChatTranscriptIdentity(hostId, payload.worktreeId, tab)!
  return { hostId, payload, identity }
}

function readPersistedQuery(hostId: string, family: string, queryKey: readonly unknown[]): unknown {
  const raw = mocks.rows.get(
    `${hostId}\0cache\0${orcaQueryStoreKey(`q1|${family}@1-${hashKey(queryKey)}`)}`
  )
  return raw ? decodeDeviceStoreValue(raw) : null
}

function messageItem(sequence: number): AgentJournalRenderItem {
  return {
    itemId: `row-${sequence}`,
    sequence,
    revision: 1,
    observedAt: sequence,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `m${sequence}` }] }
  }
}

function historyReply(): RpcResponse {
  if (historyItemsOverride) {
    const items = historyItemsOverride
    const oldest = items.reduce(
      (min, item) => Math.min(min, item.sequence),
      Number.POSITIVE_INFINITY
    )
    const newest = items.reduce((max, item) => Math.max(max, item.sequence), 0)
    const page: AgentSessionHistoryPage = {
      sessionId: 'sess-1',
      epoch: 'ep-1',
      fence: 7,
      direction: 'tail',
      items,
      removedItemIds: [],
      submissions: [],
      window: {
        oldest: { epoch: 'ep-1', sequence: oldest },
        newest: { epoch: 'ep-1', sequence: newest },
        nextCursor: { epoch: 'ep-1', sequence: oldest }
      },
      liveCursor: { epoch: 'ep-1', sequence: newest },
      hasOlder: true,
      hasNewer: false
    }
    return { id: 'hist', ok: true, result: { ok: true, page } }
  }
  const page: AgentSessionHistoryPage = {
    sessionId: 'sess-1',
    epoch: 'ep-1',
    fence: 7,
    direction: 'tail',
    items: [
      {
        itemId: 'item-2',
        sequence: 12,
        revision: 1,
        observedAt: 2_000,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'reply' }] }
      },
      {
        itemId: 'item-1',
        sequence: 11,
        revision: 1,
        observedAt: 1_500,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
      }
    ],
    removedItemIds: [],
    submissions: [
      {
        clientMessageId: 'msg-1',
        fence: 7,
        payloadFingerprint: 'fp-1',
        dispatchState: 'accepted',
        providerItemId: 'item-1',
        reason: null,
        submittedAt: 1_500,
        resolvedAt: 1_550
      }
    ],
    window: {
      oldest: { epoch: 'ep-1', sequence: 11 },
      newest: { epoch: 'ep-1', sequence: 12 },
      nextCursor: { epoch: 'ep-1', sequence: 11 }
    },
    liveCursor: { epoch: 'ep-1', sequence: 12 },
    hasOlder: true,
    hasNewer: false
  }
  return { id: 'hist', ok: true, result: { ok: true, page } }
}

function expectHomeCountsPersisted(hostId: string): void {
  expect(
    readPersistedQuery(hostId, 'worktree.homeCounts', homeWorktreeCountsKey(hostId))
  ).toMatchObject({
    state: { data: { totalWorktrees: 2, activeCount: 1, agents: [] } }
  })
}

function expectTabsPersisted(hostId: string, exec: ExecutionHostId): void {
  expect(
    readPersistedQuery(hostId, 'session.tabs', sessionTabsKey(hostId, exec, 'wt-1'))
  ).toMatchObject({
    state: { data: [{ id: 'tab-1' }] }
  })
}

afterEach(() => {
  historyItemsOverride = null
  mocks.rows.clear()
  mocks.state = 'background'
  vi.clearAllMocks()
  publishPageDeviceStore(null)
})

describe('syncPushNotificationInBackground', () => {
  it('prefetches structured chat history tail and round-trips through readStoredChatTranscript', async () => {
    const { hostId, payload, identity } = registerHost()
    await syncPushNotificationInBackground(payload)
    expect(
      mocks.sendRequest.mock.calls.find(([method]) => method === 'agentSession.history')
    ).toEqual([
      'agentSession.history',
      { sessionId: 'sess-1', direction: 'tail', limit: 40 },
      expect.not.objectContaining({ envelope: expect.anything() })
    ])
    expect(await readStoredChatTranscript(identity)).toMatchObject({
      kind: 'structured',
      journal: {
        epoch: 'ep-1',
        cursor: { epoch: 'ep-1', sequence: 12 },
        fence: 7,
        hasOlder: true,
        submissions: [{ clientMessageId: 'msg-1', dispatchState: 'accepted' }],
        items: [{ itemId: 'item-1' }, { itemId: 'item-2', body: { blocks: [{ text: 'reply' }] } }]
      }
    })
    expectHomeCountsPersisted(hostId)
    expectTabsPersisted(hostId, 'local')
  })

  it('keeps older saved rows when a tail overlaps them and stays within 500', async () => {
    const savedCount = 520
    const { hostId, payload, identity } = registerHost()
    const saved: StoredStructuredChatTranscript = {
      kind: 'structured',
      savedAt: 1,
      journal: {
        epoch: 'ep-1',
        cursor: { epoch: 'ep-1', sequence: savedCount },
        fence: 7,
        items: Array.from({ length: savedCount }, (_, index) => messageItem(index + 1)),
        submissions: [
          {
            clientMessageId: 'kept-send',
            fence: 7,
            payloadFingerprint: 'fp-old',
            dispatchState: 'accepted',
            providerItemId: 'row-10',
            reason: null,
            submittedAt: 10,
            resolvedAt: 11
          }
        ],
        hasOlder: false
      }
    }
    const value = await encodeStoredChatTranscript(saved)
    expect(value).toEqual(expect.any(String))
    await mocks.store.write(hostId, 'cache', [{ key: chatTranscriptStoreKey(identity), value }])
    historyItemsOverride = Array.from({ length: 40 }, (_, index) => messageItem(481 + index))

    await syncPushNotificationInBackground(payload)

    const stored = await readStoredChatTranscript(identity)
    expect(stored?.kind).toBe('structured')
    if (stored?.kind !== 'structured') {
      return
    }
    const ids = stored.journal.items.map((item) => item.itemId)
    expect(ids).toContain('row-100')
    expect(ids).toContain('row-481')
    expect(ids).toContain('row-520')
    expect(ids).not.toContain('row-1')
    expect(ids).toHaveLength(500)
    expect(stored.journal.submissions).toEqual([
      expect.objectContaining({ clientMessageId: 'kept-send' })
    ])
    expect(
      mocks.sendRequest.mock.calls.find(([method]) => method === 'agentSession.history')
    ).toBeTruthy()
  })

  it('routes both workspace reads to the notified runtime and never falls back to local', async () => {
    const { hostId, payload, identity } = registerHost()
    await syncPushNotificationInBackground({ ...payload, executionHost: 'runtime:srv-1' })
    for (const method of ['session.tabs.list', 'agentSession.history']) {
      expect(
        mocks.sendRequest.mock.calls.find(([name]) => name === method)?.[2]?.envelope?.executionHost
      ).toBe('runtime:srv-1')
    }
    expectTabsPersisted(hostId, 'runtime:srv-1')
    expect(
      readPersistedQuery(hostId, 'session.tabs', sessionTabsKey(hostId, 'local', 'wt-1'))
    ).toBeNull()
    expect((await readStoredChatTranscript(identity))?.kind).toBe('structured')

    for (const executionHost of ['not-a-host', 'runtime:unresolved-owner']) {
      const isolated = registerHost()
      await syncPushNotificationInBackground({ ...isolated.payload, executionHost })
      expect(mocks.sendRequest).not.toHaveBeenCalled()
      expectHomeCountsPersisted(isolated.hostId)
      expect(await readStoredChatTranscript(isolated.identity)).toBeNull()
    }
  })

  it('flushes Home and tabs while history is pending, even when it times out', async () => {
    const { hostId, payload, identity } = registerHost()
    const history = Promise.withResolvers<RpcResponse>()
    const request = mocks.sendRequest.getMockImplementation()!
    mocks.sendRequest.mockImplementation((method, params, options) =>
      method === 'agentSession.history' ? history.promise : request(method, params, options)
    )
    const sync = syncPushNotificationInBackground(payload)
    await new Promise((resolve) => setImmediate(resolve))
    expectHomeCountsPersisted(hostId)
    expectTabsPersisted(hostId, 'local')
    history.reject(new Error('history timeout'))
    await sync
    expect(await readStoredChatTranscript(identity)).toBeNull()
  })

  it('skips history for terminal panes and group members while refreshing tabs', async () => {
    for (const paneKey of ['tab-1:leaf-1', chatPaneKey('bot-group-member-1')]) {
      const { hostId, payload } = registerHost()
      await syncPushNotificationInBackground({ ...payload, paneKey })
      expect(mocks.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
        'agentSession.history'
      )
      expectTabsPersisted(hostId, 'local')
    }
  })

  it('leaves the foreground client and cache alone when active', async () => {
    const { payload } = registerHost()
    mocks.state = 'active'
    await syncPushNotificationInBackground(payload)
    expect(mocks.openStore).not.toHaveBeenCalled()
    expect(mocks.connectSession).not.toHaveBeenCalled()
  })
})
