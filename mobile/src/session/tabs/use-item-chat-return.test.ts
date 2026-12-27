// Back from an item's chat must reopen the item once, never act on a step the owner has moved on from,
// and must not strand the screen when the computer refuses the tab it asks for under Items.
import { createElement, useEffect, useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import { MobileSessionTabsStreamHealth } from './mobile-session-tabs-stream-health'
import type { PendingSessionSelection } from './pending-session-selection'
import { settlePendingSelection } from './pending-session-tab-application'
import { useItemChatReturn } from './use-item-chat-return'
import { useMobileSessionTabSwitching } from './use-mobile-session-tab-switching'

const chat = (id: string, sessionId = id): MobileSessionTab => ({
  type: 'agent-session',
  id,
  sessionId,
  agent: 'claude',
  title: id,
  isActive: false
})
const TABS = [chat('first'), chat('second'), chat('third')]

type Screen = ReturnType<typeof useItemChatReturn> & {
  active: string | null
  seq: { current: number }
  pending: { current: PendingSessionSelection | null }
  selected: { current: string | null }
  /** A tab picked by hand, or moved to by the computer or a notification. */
  show: (tabId: string) => void
  /** The tab a list from the host leaves showing. */
  list: (tabId: string | null) => void
  setTabs: (tabs: MobileSessionTab[]) => void
  setFileChat: (tabId: string | null) => void
  health: MobileSessionTabsStreamHealth<SessionTabsResult, MobileSessionTab>
}

let renderer: ReactTestRenderer | undefined
let screen: Screen

function mount(client: FakeRpcClient = createFakeRpcClient()): void {
  const Session = (): null => {
    const [tabs, setTabs] = useState<MobileSessionTab[]>(TABS)
    const [active, setActive] = useState<string | null>('first')
    const [fileChat, setFileChat] = useState<string | null>(null)
    const activeRef = useRef(active)
    useEffect(() => {
      activeRef.current = active
    })
    const seq = useRef(0)
    const selected = useRef<string | null>('first')
    const pending = useRef<PendingSessionSelection | null>(null)
    type Scope = Parameters<typeof useMobileSessionTabSwitching>[0]
    const [health] = useState(
      () =>
        new MobileSessionTabsStreamHealth<SessionTabsResult, MobileSessionTab>({
          client,
          scope: 'id:w1',
          apply: (result, source) => {
            settlePendingSelection(
              mountFixture<Parameters<typeof settlePendingSelection>[0]>({
                tabState: { selectedSessionTabIdRef: selected },
                selection: { pendingSelectionRef: pending },
                nativeChat: {},
                creation: {},
                connectionRefs: {},
                subscriptions: {}
              }),
              result,
              result.tabs,
              source
            )
            setActive(selected.current)
            return { accepted: true, effectiveTabs: result.tabs }
          },
          consumeAccepted: () => {},
          hasRecoveryNeed: () => pending.current !== null
        })
    )
    const tabState = mountFixture<Scope['tabState']>({
      sessionTabs: tabs,
      activeSessionTabId: active,
      setActiveSessionTabId: setActive,
      setActiveHandle: () => {},
      activeSessionTabIdRef: activeRef,
      selectedSessionTabIdRef: selected,
      tabSwitchSeqRef: seq
    })
    const selection = mountFixture<Scope['selection']>({
      activeSessionTab: tabs.find((tab) => tab.id === active) ?? null,
      activeHandleRef: { current: null },
      pendingBrowserFocusPageIdRef: { current: null },
      activeSessionTabTypeRef: { current: null },
      pendingSelectionRef: pending,
      switchSessionTabRef: { current: null }
    })
    const tabSwitching = useMobileSessionTabSwitching(
      mountFixture<Scope>({
        route: { worktreeId: 'w1' },
        connection: { client },
        tabState,
        selection,
        documents: { markdownDocs: new Map(), fileDocs: new Map() },
        panes: {},
        streams: { terminalDiagnosticsRef: { current: { tabSwitch: () => {} } } },
        feedback: {},
        subscriptions: { awaitingInitialRouteOpenRef: { current: false } },
        terminalSubscriber: {},
        tabApplication: {},
        documentReaders: {},
        tabReconciliation: { fetchSessionTabs: (source) => health.requestReconciliation(source) }
      })
    )
    const back = useItemChatReturn({ tabState, selection, tabSwitching }, fileChat)
    screen = {
      ...back,
      active,
      seq,
      pending,
      selected,
      show: (tabId) => {
        seq.current += 1
        setActive(tabId)
      },
      list: setActive,
      setTabs,
      setFileChat,
      health
    }
    return null
  }
  act(() => {
    renderer = create(createElement(Session))
  })
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

const reopened: string[] = []
/** Taps an item's chat over the tab showing; `lands` false leaves it opening. */
function openChat(item: string, sessionId: string, lands = true): void {
  act(() => {
    screen.rememberItemChat({
      tabId: screen.active,
      sessionId,
      only: false,
      reopen: () => reopened.push(item)
    })
  })
  if (lands) {
    act(() => screen.show(sessionId))
  }
}
const back = (): void => {
  act(() => screen.returnToItem())
}

it('goes back through each round, keeping the last five', () => {
  mount()
  reopened.length = 0
  openChat('item 1', 'second')
  openChat('item 2', 'third')
  back()
  expect([reopened, screen.active, screen.canReturnToItem]).toEqual([['item 2'], 'second', true])
  back()
  expect([reopened, screen.active, screen.canReturnToItem]).toEqual([
    ['item 2', 'item 1'],
    'first',
    false
  ])

  reopened.length = 0
  for (const round of [1, 2, 3, 4, 5, 6]) {
    openChat(`round ${round}`, round % 2 ? 'second' : 'first')
  }
  for (let presses = 0; presses < 6; presses += 1) {
    back()
  }
  expect(reopened).toEqual(['round 6', 'round 5', 'round 4', 'round 3', 'round 2'])
})

it('forgets the item once another tab shows or its chat is gone, but not under a file', () => {
  mount()
  openChat('item', 'second')
  act(() => {
    screen.setFileChat('second')
    screen.show('third')
  })
  expect(screen.canReturnToItem).toBe(true)
  act(() => {
    screen.setFileChat(null)
    screen.show('second')
  })
  expect(screen.canReturnToItem).toBe(true)
  // Even when the chat shows again.
  act(() => screen.show('first'))
  act(() => screen.show('second'))
  expect(screen.canReturnToItem).toBe(false)

  openChat('item', 'third')
  // /clear gives the same tab a new chat.
  act(() => screen.setTabs([TABS[0]!, TABS[1]!, chat('third', 'cleared')]))
  expect(screen.canReturnToItem).toBe(false)
})

it('follows its chat to the id the host opened, only while that open is the newest', () => {
  mount()
  const started = { tabId: 'first', sessionId: null, only: false, reopen: () => {} }
  act(() => screen.rememberItemChat(started))
  act(() => {
    screen.show('third')
    screen.nameItemChat(started, 'third')
  })
  expect(screen.canReturnToItem).toBe(true)

  openChat('newer', 'second', false)
  act(() => {
    screen.show('second')
    screen.nameItemChat(started, 'first')
  })
  act(() => screen.show('first'))
  expect(screen.canReturnToItem).toBe(false)
})

it('keeps the item when its chat opens before the tab list has it', () => {
  mount()
  reopened.length = 0
  const openUnlisted = (): void => {
    act(() => screen.setTabs([TABS[0]!]))
    const step = {
      tabId: 'first',
      sessionId: 'second',
      only: false,
      reopen: () => reopened.push('item')
    }
    act(() => screen.rememberItemChat(step))
    act(() => {
      screen.show('second')
      screen.nameItemChat(step, 'second')
    })
  }
  openUnlisted()
  expect(screen.canReturnToItem).toBe(true)
  act(() => screen.setTabs(TABS))
  expect(screen.canReturnToItem).toBe(true)
  back()
  expect([reopened, screen.active]).toEqual([['item'], 'first'])

  // Back can also come before the list does.
  openUnlisted()
  back()
  expect([reopened, screen.active]).toEqual([['item', 'item'], 'first'])

  // A tab picked before the list arrives still ends it.
  openUnlisted()
  act(() => screen.show('first'))
  expect(screen.canReturnToItem).toBe(false)
})

it('keeps the item through tab lists nobody asked for', () => {
  mount()
  act(() => screen.list(null))
  openChat('item', 'second', false)
  act(() => screen.list('first'))
  expect(screen.canReturnToItem).toBe(true)
  act(() => screen.show('second'))

  // A reconnect's empty or partial list, then the whole one.
  act(() => {
    screen.setTabs([TABS[0]!])
    screen.list('first')
  })
  expect(screen.canReturnToItem).toBe(false)
  act(() => {
    screen.setTabs(TABS)
    screen.list('second')
  })
  expect(screen.canReturnToItem).toBe(true)

  // A closed chat picked again later is a new visit.
  act(() => screen.setTabs([TABS[0]!]))
  act(() => {
    screen.setTabs(TABS)
    screen.show('second')
  })
  expect(screen.canReturnToItem).toBe(false)
})

it('drops only the open still on its way when Back beats it', () => {
  mount()
  reopened.length = 0
  openChat('item', 'second', false)
  // What an open captures, and checks before it switches tabs.
  const opening = screen.seq.current
  back()
  expect([reopened, screen.active, screen.seq.current === opening]).toEqual([
    ['item'],
    'first',
    false
  ])
  const next = screen.seq.current
  openChat('item', 'second', false)
  expect(screen.seq.current).toBe(next)
})

it('settles a refused return on the chat it left, once Items no longer covers the session', async () => {
  const client = createFakeRpcClient()
  mount(client)
  openChat('item', 'second')
  // Covered: the session reads no tab list.
  act(() => screen.health.setReconciliationActive(false))
  back()
  expect(screen.active).toBe('first')
  await act(async () => {
    client.requests[0]!.resolve({
      id: '1',
      ok: false,
      error: { code: 'refused', message: 'refused' },
      _meta: { runtimeId: 'runtime-a' }
    })
  })
  expect(client.requests.map(({ method }) => method)).toEqual(['session.tabs.activate'])

  await act(async () => {
    screen.health.setReconciliationActive(true)
    void screen.health.requestReconciliation()
  })
  await act(async () => {
    client.requests[1]!.resolve(
      rpcSuccess('2', {
        worktree: 'w1',
        publicationEpoch: 'host:1',
        snapshotVersion: 1,
        activeTabId: 'second',
        activeTabType: 'agent-session',
        tabs: TABS.map((tab) => ({ ...tab, isActive: tab.id === 'second' }))
      })
    )
  })
  expect([screen.active, screen.pending.current, screen.canReturnToItem]).toEqual([
    'second',
    null,
    false
  ])
})
