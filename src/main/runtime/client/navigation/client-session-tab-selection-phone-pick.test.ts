import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseMobileSelections } from '#shared/orcad-migration/orcad-migration-client-state-parsing'
import {
  ClientSessionTabSelectionStore,
  HOST_DESKTOP_SELECTION_ID,
  nextExplicitPickSeq
} from './client-session-tab-selection'
import { normalizePersistedMobileClientTabSelections } from './client-session-tab-selection-persistence'
import { ClientTabNavigation } from './client-tab-navigation'
import { ListedTabActivation } from '../../session-tabs/layout/listed-tab-activation'
import { SESSION_TAB_MUTATION_METHODS } from '../../rpc/methods/session-tabs/session-tab-mutation-methods'
import { TeammateDevices } from '../../rpc/server/teammate-devices'
import { SESSION_TAB_PHONE_PICK_METHOD } from '../../rpc/methods/session-tabs/session-tab-phone-pick-method'
import { holdChatTabPlace } from '../../session-tabs/chat/chat-tab-place-hold'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { DeviceEntry } from '../../rpc/server/pairing/device-entry'
import type { RpcContext } from '../../rpc/core'

const BOT_WORKTREE = 'folder:bot-home-1'
const OTHER_WORKTREE = 'folder:other-project'
const PERSON_WORKTREE = `person:bot-home-1:acc-teammate`
const TAB_A = 'agent-session:chat-a'
const TAB_B = 'agent-session:chat-b'
const TAB_C = 'agent-session:chat-c'
const TAB_TERM = 'term-1'

function makeSnapshot(
  worktree = BOT_WORKTREE,
  tabs: RuntimeMobileSessionTabsResult['tabs'] = [
    {
      type: 'agent-session',
      id: TAB_A,
      sessionId: 'chat-a',
      title: 'Home Chat',
      agent: 'claude',
      isActive: true
    },
    {
      type: 'agent-session',
      id: TAB_B,
      sessionId: 'chat-b',
      title: 'Side chat B',
      agent: 'claude',
      isActive: false
    },
    {
      type: 'agent-session',
      id: TAB_C,
      sessionId: 'chat-c',
      title: 'Side chat C',
      agent: 'claude',
      isActive: false
    },
    {
      type: 'terminal',
      id: TAB_TERM,
      parentTabId: TAB_TERM,
      leafId: 'leaf-1',
      title: 'Shell',
      status: 'pending-handle',
      terminal: null,
      isActive: false
    }
  ]
): RuntimeMobileSessionTabsResult {
  return {
    worktree,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: 'g1',
    activeTabId: tabs[0]?.id ?? null,
    activeTabType: tabs[0]?.type ?? null,
    tabGroups: [
      {
        id: 'g1',
        tabOrder: tabs.map((t) => (t.type === 'terminal' ? t.parentTabId : t.id)),
        activeTabId: tabs[0]
          ? tabs[0].type === 'terminal'
            ? tabs[0].parentTabId
            : tabs[0].id
          : null
      }
    ],
    tabs
  }
}

function makeDevice(overrides: Partial<DeviceEntry> & { deviceId: string }): DeviceEntry {
  return {
    name: overrides.deviceId,
    scope: 'mobile',
    pairedAt: 100,
    lastSeenAt: 200,
    ...overrides
  }
}

function callPhonePickFor(
  targetStore: ClientSessionTabSelectionStore,
  snap: RuntimeMobileSessionTabsResult,
  pairedDeviceId: string | undefined,
  activeTabId: string
) {
  return SESSION_TAB_PHONE_PICK_METHOD.handler(
    SESSION_TAB_PHONE_PICK_METHOD.params!.parse({ worktree: `id:${BOT_WORKTREE}`, activeTabId }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: phonePick only reads runtime, pairedDeviceId, and clientKind.
    {
      runtime: {
        parts: {
          catalog: {
            getExplicitSessionWorktreeIdSelector: (s: string) => s.replace(/^id:/, ''),
            resolveWorkspaceSelector: async (s: string) => ({ id: s.replace(/^id:/, '') })
          },
          host: {
            store: { getBots: () => [{ id: 'bot-1', folderWorkspaceId: 'bot-home-1' }] },
            botShareDevices: { isOwnerMobileDevice: (id: string) => id === 'phone-1' }
          },
          tabs: {
            mobileSessionTabsByWorktree: new Map([[BOT_WORKTREE, snap]]),
            clientSessionTabSelections: targetStore
          }
        }
      },
      pairedDeviceId,
      clientKind: 'desktop'
    } as unknown as RpcContext
  )
}

describe('phone continuation selection state and boundaries', () => {
  it('persists selectedAt through serialize, normalize, hydrate, and orcad migration parsing', () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot()
    store.activate(snapshot, 'phone-1', TAB_B, { selectedAt: 5000 })
    store.activate(snapshot, HOST_DESKTOP_SELECTION_ID, TAB_A, { selectedAt: 2000 })

    const serialized = store.serialize()
    expect(serialized['phone-1']?.[BOT_WORKTREE]?.selectedAt).toBe(5000)
    expect(serialized[HOST_DESKTOP_SELECTION_ID]?.[BOT_WORKTREE]?.selectedAt).toBe(2000)

    const normalized = normalizePersistedMobileClientTabSelections({
      ...serialized,
      bad: {
        [BOT_WORKTREE]: {
          activeTabId: TAB_B,
          activeGroupId: 'g1',
          activeTabIdByGroupId: { g1: TAB_B },
          selectedAt: -1
        }
      }
    })
    expect(normalized['phone-1']?.[BOT_WORKTREE]?.selectedAt).toBe(5000)
    expect(normalized['bad']?.[BOT_WORKTREE]?.selectedAt).toBeUndefined()

    const parsed = parseMobileSelections(serialized)
    expect(parsed['phone-1']?.[BOT_WORKTREE]?.selectedAt).toBe(5000)
    expect(() =>
      parseMobileSelections({
        'phone-1': {
          [BOT_WORKTREE]: {
            activeTabId: TAB_B,
            activeGroupId: 'g1',
            activeTabIdByGroupId: { g1: TAB_B },
            selectedAt: 'invalid'
          }
        }
      })
    ).toThrow()

    const rehydrated = new ClientSessionTabSelectionStore()
    rehydrated.hydrate(normalized)
    expect(
      rehydrated.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        isOwnerMobileDevice: (id) => id === 'phone-1'
      })
    ).toEqual({
      deviceId: 'phone-1',
      tabId: TAB_B,
      sessionId: 'chat-b',
      title: 'Side chat B',
      selectedAt: 5000
    })
  })

  it('keeps selectedAt unchanged on project, follow broadcasts, and close fallback', () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot()
    const emitToClient = vi.fn()
    const nav = new ClientTabNavigation({
      getSelections: () => store,
      tabListOf: () => 'host',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ClientTabNavigation only reads clientNavigationId on listeners in this test.
      getListeners: () => [{ clientNavigationId: 'phone-1' } as never],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ClientTabNavigation only reads clientNavigationId on listeners in this test.
      getListenersOf: () => [{ clientNavigationId: 'phone-1' } as never],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: emitToClient is mocked and never inspects the delivery token.
      createDelivery: () => ({}) as never,
      emitToClient,
      withHolds: (frame) => frame,
      readListOfClient: async () => snapshot,
      resolveChatRowsKey: (id) => id
    })

    // Local desktop explicitly picked A at t=1000.
    nav.apply(snapshot, TAB_A, 'caller', undefined, false, undefined, { selectedAt: 1000 })
    // Broadcast follow moves phone to C without stamping selectedAt on the phone.
    nav.apply(snapshot, TAB_C, 'clients', undefined, false, undefined, { selectedAt: 2000 })
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]?.selectedAt).toBeUndefined()

    // Explicit phone pick B at t=2000 records selectedAt bound to B.
    nav.apply(snapshot, TAB_B, 'caller', 'phone-1', false, undefined, { selectedAt: 2000 })
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]?.selectedAt).toBe(2000)

    // Subsequent passive follow from B@2000 to C must keep the baseline but mark it ineligible.
    nav.apply(snapshot, TAB_C, 'clients')
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]).toMatchObject({
      selectedAt: 2000,
      selectedAtReplaced: true
    })
    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        currentActiveTabId: TAB_A,
        isOwnerMobileDevice: (id) => id === 'phone-1'
      })
    ).toBeNull()

    // Passive follow back to B must not resurrect the old timestamp.
    nav.apply(snapshot, TAB_B, 'clients')
    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        currentActiveTabId: TAB_A,
        isOwnerMobileDevice: (id) => id === 'phone-1'
      })
    ).toBeNull()

    // Explicit phone pick B at t=3000 records selectedAt.
    nav.apply(snapshot, TAB_B, 'caller', 'phone-1', false, undefined, { selectedAt: 3000 })
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]?.selectedAt).toBe(3000)

    // Subsequent projection preserves selectedAt=3000 while B is temporarily omitted (guest swap).
    store.project(
      makeSnapshot(
        BOT_WORKTREE,
        snapshot.tabs.filter((t) => t.id !== TAB_B)
      ),
      'phone-1'
    )
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]?.selectedAt).toBe(3000)

    // Accepting on desktop with navigation:'caller' advances desktop selectedAt and leaves phone on B.
    nav.apply(snapshot, TAB_C, 'caller', undefined, false, undefined, { selectedAt: 4000 })
    expect(store.serialize()[HOST_DESKTOP_SELECTION_ID]?.[BOT_WORKTREE]?.selectedAt).toBe(4000)
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]?.activeTabId).toBe(TAB_B)
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]?.selectedAt).toBe(3000)
  })

  it('enforces newest owner mobile pick, open chat filter, and closed-tab exclusion', () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot()
    const ownerDevices = new Set(['phone-old', 'phone-new', 'phone-relayed'])

    // Desktop picked A at 2000.
    store.activate(snapshot, HOST_DESKTOP_SELECTION_ID, TAB_A, { selectedAt: 2000 })
    // Legacy phone without selectedAt is ignored.
    store.activate(snapshot, 'phone-old', TAB_B)
    // Newer owner phone on terminal tab is ignored.
    store.activate(snapshot, 'phone-relayed', TAB_TERM, { selectedAt: 6000 })
    // Teammate phone newer than everything is ignored.
    store.activate(snapshot, 'teammate-phone', TAB_C, { selectedAt: 9999 })
    // Paired desktop newer than everything is ignored.
    store.activate(snapshot, 'paired-desktop', TAB_C, { selectedAt: 9998 })
    // Valid owner phone on chat B at 4000 wins.
    store.activate(snapshot, 'phone-new', TAB_B, { selectedAt: 4000 })

    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        currentActiveTabId: TAB_A,
        isOwnerMobileDevice: (id) => ownerDevices.has(id)
      })
    ).toMatchObject({ deviceId: 'phone-new', sessionId: 'chat-b', selectedAt: 4000 })

    // Same active sessionId on desktop (even under a slot tab id) returns null.
    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        currentActiveTabId: 'agent-chat-tab-v1-slot-b',
        currentActiveSessionId: 'chat-b',
        isOwnerMobileDevice: (id) => ownerDevices.has(id)
      })
    ).toBeNull()

    // Same active tab on desktop returns null.
    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        currentActiveTabId: TAB_B,
        isOwnerMobileDevice: (id) => ownerDevices.has(id)
      })
    ).toBeNull()

    // Closed chat (absent from live snapshot) returns null.
    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot: makeSnapshot(
          BOT_WORKTREE,
          snapshot.tabs.filter((t) => t.id !== TAB_B)
        ),
        currentActiveTabId: TAB_A,
        isOwnerMobileDevice: (id) => ownerDevices.has(id)
      })
    ).toBeNull()

    // Chat hidden/closed on the phone itself returns null.
    store.forgetTabs(BOT_WORKTREE, [TAB_B], 'host', 'phone-new')
    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        currentActiveTabId: TAB_A,
        isOwnerMobileDevice: (id) => ownerDevices.has(id)
      })
    ).toBeNull()

    // Newer desktop pick suppresses older phone pick.
    store.activate(snapshot, 'phone-new', TAB_B, { selectedAt: 4000 })
    store.activate(snapshot, HOST_DESKTOP_SELECTION_ID, TAB_A, { selectedAt: 5000 })
    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        currentActiveTabId: TAB_A,
        isOwnerMobileDevice: (id) => ownerDevices.has(id)
      })
    ).toBeNull()
  })

  it('rejects teammate devices, desktops, pending offers, and revoked devices in isOwnerMobileDevice', () => {
    const registryDevices = new Map<string, DeviceEntry>([
      ['owner-phone', makeDevice({ deviceId: 'owner-phone' })],
      ['owner-desktop', makeDevice({ deviceId: 'owner-desktop', scope: 'runtime' })],
      ['relayed-phone', makeDevice({ deviceId: 'relayed-phone', parentDeviceId: 'owner-desktop' })],
      [
        'orphan-relayed',
        makeDevice({ deviceId: 'orphan-relayed', parentDeviceId: 'missing-desktop' })
      ],
      ['pending-qr', makeDevice({ deviceId: 'pending-qr', lastSeenAt: 0 })]
    ])
    const shareDevices = new Map([['teammate-phone', { botId: 'bot-1', accountId: 'acc-1' }]])
    const teammates = new TeammateDevices({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isOwnerMobileDevice only calls store().get().
      store: () => ({ get: (id: string) => shareDevices.get(id) ?? null }) as never,
      registry: () => ({
        getDevice: (id: string) => registryDevices.get(id) ?? null,
        lookupDeviceKey: () => ({ kind: 'unknown' })
      }),
      sockets: () => null,
      teammates: () => undefined,
      queueRelayDeviceRevoke: () => true,
      removePhoneCredential: async () => {},
      relayDemandChanged: () => {},
      forgetNavigationState: () => {},
      settleRemovedClient: () => {}
    })

    expect(teammates.isOwnerMobileDevice('owner-phone')).toBe(true)
    expect(teammates.isOwnerMobileDevice('relayed-phone')).toBe(true)
    expect(teammates.isOwnerMobileDevice('owner-desktop')).toBe(false)
    expect(teammates.isOwnerMobileDevice('orphan-relayed')).toBe(false)
    expect(teammates.isOwnerMobileDevice('pending-qr')).toBe(false)
    expect(teammates.isOwnerMobileDevice('teammate-phone')).toBe(false)
    expect(teammates.isOwnerMobileDevice('revoked-phone')).toBe(false)
  })

  it('refuses teammate callers, mobile callers, person workspaces, and non-bot workspaces in RPC handler', async () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot(BOT_WORKTREE)
    store.activate(snapshot, 'owner-phone', TAB_B, { selectedAt: 5000 })

    const snapshots = new Map([
      [BOT_WORKTREE, snapshot],
      [OTHER_WORKTREE, makeSnapshot(OTHER_WORKTREE)]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.phonePick only accesses catalog, host.store, host.botShareDevices, and tabs.
    const runtime = {
      parts: {
        catalog: {
          getExplicitSessionWorktreeIdSelector: (s: string) => s.replace(/^id:/, ''),
          resolveWorkspaceSelector: async (s: string) => ({ id: s.replace(/^id:/, '') })
        },
        host: {
          store: {
            getBots: () => [{ id: 'bot-1', folderWorkspaceId: 'bot-home-1' }]
          },
          botShareDevices: {
            isOwnerMobileDevice: (id: string) => id === 'owner-phone'
          }
        },
        tabs: {
          mobileSessionTabsByWorktree: snapshots,
          clientSessionTabSelections: store
        }
      }
    } as unknown as RpcContext['runtime']

    const call = (worktree: string, ctx: Partial<RpcContext> = {}) =>
      SESSION_TAB_PHONE_PICK_METHOD.handler(
        SESSION_TAB_PHONE_PICK_METHOD.params!.parse({ worktree, activeTabId: TAB_A }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.phonePick only reads runtime, pairedDeviceId, clientKind, and callerScope.
        { runtime, ...ctx } as RpcContext
      )

    expect(await call(`id:${BOT_WORKTREE}`)).toEqual({
      tabId: TAB_B,
      sessionId: 'chat-b',
      title: 'Side chat B',
      selectedAt: 5000
    })
    expect(
      await call(`id:${BOT_WORKTREE}`, {
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acc-1' }
      })
    ).toBeNull()
    expect(await call(`id:${BOT_WORKTREE}`, { clientKind: 'mobile' })).toBeNull()
    expect(await call(`id:${PERSON_WORKTREE}`)).toBeNull()
    expect(await call(`id:${OTHER_WORKTREE}`)).toBeNull()
  })

  it('rejects out-of-order older explicit completions even after passive follow (5115314253)', () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot()
    const emitToClient = vi.fn()
    const nav = new ClientTabNavigation({
      getSelections: () => store,
      tabListOf: () => 'host',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ClientTabNavigation only reads clientNavigationId on listeners in this test.
      getListeners: () => [{ clientNavigationId: 'phone-1' } as never],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ClientTabNavigation only reads clientNavigationId on listeners in this test.
      getListenersOf: () => [{ clientNavigationId: 'phone-1' } as never],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: emitToClient is mocked and never inspects the delivery token.
      createDelivery: () => ({}) as never,
      emitToClient,
      withHolds: (frame) => frame,
      readListOfClient: async () => snapshot,
      resolveChatRowsKey: (id) => id
    })

    // B (t=2000) completes first; delayed A (t=1000) arrives after it.
    nav.apply(snapshot, TAB_B, 'caller', 'phone-1', false, undefined, { selectedAt: 2000 })
    const afterStale = nav.apply(snapshot, TAB_A, 'caller', 'phone-1', false, undefined, {
      selectedAt: 1000
    })
    expect(afterStale.activeTabId).toBe(TAB_B)
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]).toMatchObject({
      activeTabId: TAB_B,
      selectedAt: 2000
    })

    // Passive follow moves phone to C (retaining baseline as replaced); delayed A (t=1000) must still be rejected.
    nav.apply(snapshot, TAB_C, 'clients')
    nav.apply(snapshot, TAB_A, 'caller', 'phone-1', false, undefined, { selectedAt: 1000 })
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]).toMatchObject({
      activeTabId: TAB_C,
      selectedAt: 2000,
      selectedAtReplaced: true
    })
  })

  it('uses RPC entry requestedAt and never stamps host desktop for watched owner activations (5115314251, 5115314257)', async () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot()
    const emitToClient = vi.fn()
    const nav = new ClientTabNavigation({
      getSelections: () => store,
      tabListOf: () => 'host',
      getListeners: () => [],
      getListenersOf: () => [],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: emitToClient is mocked and never inspects the delivery token.
      createDelivery: () => ({}) as never,
      emitToClient,
      withHolds: (frame) => frame,
      readListOfClient: async () => snapshot,
      resolveChatRowsKey: (id) => id
    })
    const activation = new ListedTabActivation(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: non-terminal owner activation only reads these collaborators.
        window: { notifier: null, hasAuthoritativeWindow: () => false } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        host: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        records: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: catalog only resolves the explicit worktree selector.
        catalog: {
          getExplicitSessionWorktreeIdSelector: (s: string) => s.replace(/^id:/, ''),
          resolveWorkspaceSelector: async (s: string) => ({ id: s.replace(/^id:/, '') })
        } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        ptyHost: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        sessions: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        browser: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: non-terminal path only reads tabs listed below.
        tabs: {
          personTabListOf: (_person: unknown, wt: string) => wt,
          hydrateHeadlessMobileSessionTabsFromWorkspaceSession: () => new Set(),
          refreshMobileSessionPtyRecords: async () => null,
          readRuns: { read: () => null },
          mobileSessionTabsByWorktree: new Map([[BOT_WORKTREE, snapshot]]),
          queueChatTabChanges: { pendingOpenIn: () => undefined },
          savedHeadlessTabs: { setActiveChat: () => undefined },
          publishSessionTabs: () => undefined,
          getMobileSessionTabsForWorktree: async () => snapshot
        } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        restoredPanes: (() => ({})) as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        resume: (() => ({})) as never
      },
      nav,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
      {} as never
    )

    // 5115314257: watched owner activation (no clientNavigationId) must NOT stamp HOST_DESKTOP_SELECTION_ID.
    await activation.activate(`id:${BOT_WORKTREE}`, TAB_A, undefined, {
      person: 'owner',
      watched: true,
      navigation: 'caller',
      requestedAt: 5000
    })
    expect(store.serialize()[HOST_DESKTOP_SELECTION_ID]).toBeUndefined()

    // 5115314251: RPC captures requestedAt before inventory await and passes watched flag through.
    const activateMethod = SESSION_TAB_MUTATION_METHODS.find(
      (m) => m.name === 'session.tabs.activate'
    )!
    let receivedOpts: Record<string, unknown> | undefined
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1000)
      const runtime = {
        parts: {
          layout: {
            answerLayoutWrite: async (fn: () => Promise<object>) => ({
              ...(await fn()),
              frameSeq: 0
            })
          },
          catalog: {
            getExplicitSessionWorktreeIdSelector: (s: string) => s.replace(/^id:/, ''),
            resolveWorkspaceSelector: async (s: string) => ({ id: s.replace(/^id:/, '') })
          },
          browser: {},
          tabs: {
            callerTabLists: { selectorOf: async (s: string) => s },
            listMobileSessionTabs: async () => {
              // Simulate a later desktop pick happening while RPC prepares inventory.
              vi.setSystemTime(2000)
              return snapshot
            },
            clientTabLists: {
              readViewed: async () => {
                vi.setSystemTime(2000)
                return { list: 'host', frame: snapshot }
              }
            }
          },
          tabEdits: {
            activateMobileSessionTab: async (
              _wt: string,
              _tabId: string,
              _leafId: string | undefined,
              opts: Record<string, unknown>
            ) => {
              receivedOpts = opts
              return snapshot
            }
          }
        }
      }
      await activateMethod.handler(
        activateMethod.params!.parse({
          worktree: `id:${BOT_WORKTREE}`,
          tabId: TAB_B,
          person: 'owner',
          navigation: 'caller'
        }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.activate only reads runtime here.
        { runtime } as unknown as RpcContext
      )
      expect(receivedOpts?.requestedAt).toBe(1000)
      expect(receivedOpts?.watched).toBe(true)

      // Own list path exercises listMobileSessionTabs (not readViewed) and moves clock to 2000.
      vi.setSystemTime(1000)
      let ownOpts: Record<string, unknown> | undefined
      runtime.parts.tabEdits.activateMobileSessionTab = async (
        _wt: string,
        _tabId: string,
        _leafId: string | undefined,
        opts: Record<string, unknown>
      ) => {
        ownOpts = opts
        return snapshot
      }
      await activateMethod.handler(
        activateMethod.params!.parse({
          worktree: `id:${BOT_WORKTREE}`,
          tabId: TAB_B,
          navigation: 'caller'
        }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.activate only reads runtime here.
        { runtime } as unknown as RpcContext
      )
      expect(ownOpts?.requestedAt).toBe(1000)
      expect(ownOpts?.watched).toBeUndefined()
      expect(typeof ownOpts?.requestedSeq).toBe('number')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the later same-millisecond pick when an earlier RPC completes last (900ms A vs B)', async () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot()
    const nav = new ClientTabNavigation({
      getSelections: () => store,
      tabListOf: () => 'host',
      getListeners: () => [],
      getListenersOf: () => [],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: emitToClient is mocked and never inspects the delivery token.
      createDelivery: () => ({}) as never,
      emitToClient: vi.fn(),
      withHolds: (frame) => frame,
      readListOfClient: async () => snapshot,
      resolveChatRowsKey: (id) => id
    })
    const activation = new ListedTabActivation(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: non-terminal path only reads these fields.
        window: { notifier: null, hasAuthoritativeWindow: () => false } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        host: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        records: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: catalog only resolves the explicit worktree selector.
        catalog: {
          getExplicitSessionWorktreeIdSelector: (s: string) => s.replace(/^id:/, ''),
          resolveWorkspaceSelector: async (s: string) => ({ id: s.replace(/^id:/, '') })
        } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        ptyHost: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        sessions: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        browser: {} as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: non-terminal path only reads tabs listed below.
        tabs: {
          personTabListOf: (_person: unknown, wt: string) => wt,
          hydrateHeadlessMobileSessionTabsFromWorkspaceSession: () => new Set(),
          refreshMobileSessionPtyRecords: async () => null,
          readRuns: { read: () => null },
          mobileSessionTabsByWorktree: new Map([[BOT_WORKTREE, snapshot]]),
          queueChatTabChanges: { pendingOpenIn: () => undefined },
          savedHeadlessTabs: { setActiveChat: () => undefined },
          publishSessionTabs: () => undefined,
          getMobileSessionTabsForWorktree: async () => snapshot
        } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        restoredPanes: (() => ({})) as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
        resume: (() => ({})) as never
      },
      nav,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in non-terminal path.
      {} as never
    )
    const activateMethod = SESSION_TAB_MUTATION_METHODS.find(
      (m) => m.name === 'session.tabs.activate'
    )!
    let releaseA!: () => void
    const aGate = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    let calls = 0
    const runtime = {
      parts: {
        layout: {
          answerLayoutWrite: async (fn: () => Promise<object>) => ({ ...(await fn()), frameSeq: 0 })
        },
        catalog: {
          getExplicitSessionWorktreeIdSelector: (s: string) => s.replace(/^id:/, ''),
          resolveWorkspaceSelector: async (s: string) => ({ id: s.replace(/^id:/, '') })
        },
        browser: {},
        tabs: {
          callerTabLists: { selectorOf: async (s: string) => s },
          listMobileSessionTabs: async () => {
            if (++calls === 1) {
              await aGate
            }
            return snapshot
          },
          clientTabLists: { readViewed: async () => ({ list: 'host', frame: snapshot }) }
        },
        tabEdits: {
          activateMobileSessionTab: (
            wt: string,
            tabId: string,
            leafId: string | undefined,
            opts: Parameters<ListedTabActivation['activate']>[3]
          ) => activation.activate(wt, tabId, leafId, opts)
        }
      }
    }
    vi.useFakeTimers()
    try {
      vi.setSystemTime(900)
      const callRpc = (tabId: string) =>
        activateMethod.handler(
          activateMethod.params!.parse({
            worktree: `id:${BOT_WORKTREE}`,
            tabId,
            navigation: 'caller'
          }),
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.activate only reads runtime, pairedDeviceId, and clientKind here.
          { runtime, pairedDeviceId: 'phone-1', clientKind: 'mobile' } as unknown as RpcContext
        )

      const pendingA = callRpc(TAB_A)
      await callRpc(TAB_B)
      releaseA()
      await pendingA

      expect(store.serialize()['phone-1']?.[BOT_WORKTREE]).toMatchObject({
        activeTabId: TAB_B,
        selectedAt: 900
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks auto-replaced selections ineligible while preserving watermark and desktop comparison timestamp', () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot()
    const seqA = nextExplicitPickSeq()
    const seqB = nextExplicitPickSeq()
    const seqC = nextExplicitPickSeq()

    store.activate(snapshot, HOST_DESKTOP_SELECTION_ID, TAB_A, { selectedAt: 2000 })
    store.activate(snapshot, 'phone-1', TAB_B, { selectedAt: 3000, seq: seqB })

    const movePhone = store.holdShownTab(BOT_WORKTREE, TAB_B)
    expect(movePhone(TAB_C)).toBe(true)

    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]).toMatchObject({
      activeTabId: TAB_C,
      selectedAt: 3000,
      selectedAtReplaced: true
    })
    // Passive follow on the same tab must not promote the replacement to explicit.
    store.activate(snapshot, 'phone-1', TAB_C)
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]?.selectedAtReplaced).toBe(true)
    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        currentActiveTabId: TAB_A,
        currentActiveSessionId: 'chat-a',
        isOwnerMobileDevice: (id) => id === 'phone-1'
      })
    ).toBeNull()

    // Desktop comparison timestamp is preserved when desktop chat is replaced automatically.
    const moveDesktop = store.holdShownTab(BOT_WORKTREE, TAB_A)
    expect(moveDesktop(TAB_B)).toBe(true)
    expect(store.serialize()[HOST_DESKTOP_SELECTION_ID]?.[BOT_WORKTREE]).toMatchObject({
      activeTabId: TAB_B,
      selectedAt: 2000,
      selectedAtReplaced: true
    })

    // Earlier out-of-order phone completion at same ms is still rejected by preserved watermark.
    store.activate(snapshot, 'phone-1', TAB_A, { selectedAt: 3000, seq: seqA })
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]).toMatchObject({
      activeTabId: TAB_C,
      selectedAt: 3000,
      selectedAtReplaced: true
    })

    // A newer explicit phone pick clears the replacement flag and triggers continuation.
    store.activate(snapshot, 'phone-1', TAB_C, { selectedAt: 3000, seq: seqC })
    expect(store.serialize()['phone-1']?.[BOT_WORKTREE]?.selectedAtReplaced).toBeUndefined()
    expect(
      store.newestNewerPhoneChatPick({
        worktreeId: BOT_WORKTREE,
        snapshot,
        currentActiveTabId: TAB_B,
        currentActiveSessionId: 'chat-b',
        isOwnerMobileDevice: (id) => id === 'phone-1'
      })
    ).toMatchObject({ deviceId: 'phone-1', tabId: TAB_C, sessionId: 'chat-c', selectedAt: 3000 })
  })

  it('preserves paired desktop selectedAt on holdChatTabPlace replacement via phonePick RPC', async () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot()
    const tabs = {
      mobileSessionTabsByWorktree: new Map([[BOT_WORKTREE, snapshot]]),
      clientSessionTabSelections: store,
      notifyMobileSessionTabsChanged: vi.fn()
    }
    store.activate(snapshot, 'phone-1', TAB_A, { selectedAt: 1000 })
    store.activate(snapshot, 'desktop-1', TAB_B, { selectedAt: 2000 })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holdChatTabPlace only reads these three fields.
    holdChatTabPlace(tabs as unknown as SessionTabLists, 'chat-b')('chat-c')
    expect(store.serialize()['desktop-1']?.[BOT_WORKTREE]?.activeTabId).toBe(TAB_C)
    expect(await callPhonePickFor(store, snapshot, 'desktop-1', TAB_C)).toBeNull()
    expect(store.serialize()['desktop-1']?.[BOT_WORKTREE]?.selectedAt).toBe(2000)

    store.activate(snapshot, HOST_DESKTOP_SELECTION_ID, TAB_A, { selectedAt: 1500 })
    store.activate(snapshot, 'phone-1', TAB_B, { selectedAt: 3000 })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holdChatTabPlace only reads these three fields.
    holdChatTabPlace(tabs as unknown as SessionTabLists, 'chat-b')('chat-c')
    expect(await callPhonePickFor(store, snapshot, undefined, TAB_A)).toBeNull()

    const serialized = store.serialize()
    expect(parseMobileSelections(serialized)['phone-1']?.[BOT_WORKTREE]?.selectedAtReplaced).toBe(
      true
    )
    const restarted = new ClientSessionTabSelectionStore()
    restarted.hydrate(normalizePersistedMobileClientTabSelections(serialized))
    expect(await callPhonePickFor(restarted, snapshot, undefined, TAB_A)).toBeNull()

    store.activate(snapshot, 'phone-1', TAB_C, { selectedAt: 3000 })
    expect(await callPhonePickFor(store, snapshot, undefined, TAB_A)).toMatchObject({
      tabId: TAB_C,
      sessionId: 'chat-c',
      selectedAt: 3000
    })
  })

  it('keeps caller baseline across close-during-replacement and passive navigation (5116543840, 5116543847)', async () => {
    const store = new ClientSessionTabSelectionStore()
    const snapshot = makeSnapshot()
    const snapshotWithCOnly = makeSnapshot(
      BOT_WORKTREE,
      snapshot.tabs.filter((t) => t.id !== TAB_B)
    )
    const tabs = {
      mobileSessionTabsByWorktree: new Map([[BOT_WORKTREE, snapshot]]),
      clientSessionTabSelections: store,
      notifyMobileSessionTabsChanged: vi.fn()
    }
    const nav = new ClientTabNavigation({
      getSelections: () => store,
      tabListOf: () => 'host',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ClientTabNavigation only reads clientNavigationId.
      getListeners: () => [{ clientNavigationId: 'desktop-1' } as never],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ClientTabNavigation only reads clientNavigationId.
      getListenersOf: () => [{ clientNavigationId: 'desktop-1' } as never],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: emitToClient is mocked.
      createDelivery: () => ({}) as never,
      emitToClient: vi.fn(),
      withHolds: (frame) => frame,
      readListOfClient: async () => snapshot,
      resolveChatRowsKey: (id) => id
    })
    const restart = (target: ClientSessionTabSelectionStore) => {
      const next = new ClientSessionTabSelectionStore()
      next.hydrate(normalizePersistedMobileClientTabSelections(target.serialize()))
      return next
    }

    store.activate(snapshot, 'phone-1', TAB_A, { selectedAt: 1000 })
    store.activate(snapshot, 'desktop-1', TAB_B, { selectedAt: 2000 })
    store.activate(snapshot, HOST_DESKTOP_SELECTION_ID, TAB_B, { selectedAt: 2000 })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holdChatTabPlace only reads these three fields.
    const moveReplaced = holdChatTabPlace(tabs as unknown as SessionTabLists, 'chat-b')
    store.forgetTabs(BOT_WORKTREE, [TAB_B])
    tabs.mobileSessionTabsByWorktree.set(BOT_WORKTREE, snapshotWithCOnly)
    moveReplaced('chat-c')
    store.project(snapshotWithCOnly, 'desktop-1')
    store.project(snapshotWithCOnly, HOST_DESKTOP_SELECTION_ID)
    expect(store.serialize()['desktop-1']?.[BOT_WORKTREE]).toMatchObject({
      activeTabId: TAB_C,
      selectedAt: 2000,
      selectedAtReplaced: true
    })
    const afterReplace = restart(store)
    expect(await callPhonePickFor(afterReplace, snapshotWithCOnly, 'desktop-1', TAB_C)).toBeNull()
    expect(await callPhonePickFor(afterReplace, snapshotWithCOnly, undefined, TAB_C)).toBeNull()

    store.activate(snapshot, 'desktop-1', TAB_A, { selectedAt: 5000 })
    nav.apply(snapshot, TAB_C, 'clients')
    store.activate(snapshot, 'phone-1', TAB_B, { selectedAt: 4000 })
    expect(store.serialize()['desktop-1']?.[BOT_WORKTREE]).toMatchObject({
      activeTabId: TAB_C,
      selectedAt: 5000,
      selectedAtReplaced: true
    })
    expect(await callPhonePickFor(restart(store), snapshot, 'desktop-1', TAB_C)).toBeNull()

    store.activate(snapshot, 'phone-1', TAB_C)
    expect(await callPhonePickFor(restart(store), snapshot, 'desktop-2', TAB_A)).toBeNull()
  })
})
