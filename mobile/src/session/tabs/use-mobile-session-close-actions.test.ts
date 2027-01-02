// Closing a tab must keep working after connect, redial or migration on the same client, while a
// confirmation captured before a reconnect still refuses and an in-flight reply still settles.
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/mount-fixture'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileSessionCloseActionsScope } from './mobile-session-close-actions-scope'
import type { MobileSessionTab } from './mobile-session-tabs'
import { useMobileSessionCloseActions } from './use-mobile-session-close-actions'

vi.mock('react-native', () => ({
  Keyboard: { dismiss: () => {} },
  Platform: { OS: 'ios' }
}))
vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

type Actions = ReturnType<typeof useMobileSessionCloseActions>
type ConnectionSnapshot = {
  state: ConnectionState
  generation: number
  connectedAt: number | null
}

const terminalTab = (id: string, terminal = `term-${id}`): MobileSessionTab => ({
  type: 'terminal',
  id,
  title: id,
  isActive: false,
  terminal
})

let renderer: ReactTestRenderer | undefined
let queryClient: QueryClient | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  queryClient?.clear()
  queryClient = undefined
})

function mountCloseActions(tabs: MobileSessionTab[], initial: ConnectionSnapshot) {
  let snapshot: ConnectionSnapshot = { ...initial }
  const client: FakeRpcClient = createFakeRpcClient({
    getState: () => snapshot.state,
    getGeneration: () => snapshot.generation,
    getLastConnectedAt: () => snapshot.connectedAt
  })
  const tabsRef = { current: [...tabs] }
  const toasts: string[] = []
  let actions!: Actions
  const scope = mountFixture<MobileSessionCloseActionsScope>({
    route: { hostId: 'host-1', worktreeId: 'wt-1' },
    connection: { client },
    tabState: {
      sessionTabsRef: tabsRef,
      setSessionTabs: () => {},
      closedTabTombstonesRef: { current: new Map() },
      setActiveHandle: () => {},
      setActiveSessionTabId: () => {},
      activeSessionTabIdRef: { current: null },
      selectedSessionTabIdRef: { current: null }
    },
    terminalState: {
      closingTerminalTabsRef: { current: new Set() },
      terminalRowHandlesRef: { current: new Map() }
    },
    documents: {},
    sheets: {},
    streams: { terminalRefs: { current: new Map() } },
    selection: {
      activeHandleRef: { current: null },
      activeSessionTabTypeRef: { current: null },
      pendingSelectionRef: { current: null },
      pendingBrowserFocusPageIdRef: { current: null },
      switchSessionTabRef: { current: null }
    },
    feedback: {
      showToast: (toast) => {
        toasts.push(typeof toast === 'string' ? toast : toast.message)
        return true
      }
    },
    subscriptions: { unsubscribeTerminal: () => {} },
    terminalSubscriber: {},
    terminalList: {},
    tabApplication: {},
    tabReconciliation: { forgetLastSessionTab: () => {}, fetchSessionTabs: async () => {} }
  })

  function Screen(): null {
    actions = useMobileSessionCloseActions(scope)
    return null
  }

  const nextQueryClient = new QueryClient()
  queryClient = nextQueryClient
  act(() => {
    renderer = create(
      createElement(QueryClientProvider, { client: nextQueryClient }, createElement(Screen))
    )
  })

  return {
    client,
    tabsRef,
    toasts,
    actions: () => actions,
    transition(next: Partial<ConnectionSnapshot>) {
      snapshot = { ...snapshot, ...next }
      act(() => {
        client.pushState(snapshot.state)
      })
    }
  }
}

async function closeAndReply(
  close: Actions['handleCloseSessionTab'],
  client: FakeRpcClient,
  tab: MobileSessionTab
): Promise<boolean> {
  const sentBefore = client.requests.length
  const pending = close(tab)
  expect(client.requests).toHaveLength(sentBefore + 1)
  const request = client.requests[sentBefore]
  expect(request?.method).toBe('session.tabs.close')
  let closed = false
  await act(async () => {
    request?.resolve(rpcSuccess('1', { closed: true, retirementConfirmed: true }))
    closed = await pending
  })
  return closed
}

it('closes tabs after connect, redial and same-state migration on the same client', async () => {
  const a = terminalTab('a')
  const b = terminalTab('b')
  const c = terminalTab('c')
  const d = terminalTab('d')
  const screen = mountCloseActions([a, b, c, d], {
    state: 'connecting',
    generation: 1,
    connectedAt: null
  })

  screen.transition({ state: 'connected', connectedAt: 1_000 })
  expect(await closeAndReply(screen.actions().handleCloseSessionTab, screen.client, a)).toBe(true)

  screen.transition({ state: 'reconnecting' })
  screen.transition({ state: 'connected', connectedAt: 2_000 })
  expect(await closeAndReply(screen.actions().handleCloseSessionTab, screen.client, b)).toBe(true)

  // Connected-to-connected migration advances generation/timestamp without changing client state.
  screen.transition({ state: 'connected', generation: 2, connectedAt: 3_000 })
  expect(await closeAndReply(screen.actions().handleCloseSessionTab, screen.client, c)).toBe(true)

  // Same-millisecond migration advances only generation while connectedAt stays identical.
  screen.transition({ state: 'connected', generation: 3, connectedAt: 3_000 })
  expect(await closeAndReply(screen.actions().handleCloseSessionTab, screen.client, d)).toBe(true)
  expect(screen.toasts).toEqual([])
})

it('refuses a close captured before a reconnect while the fresh handler closes', async () => {
  const a = terminalTab('a')
  const screen = mountCloseActions([a], {
    state: 'connected',
    generation: 1,
    connectedAt: 1_000
  })
  const beforeReconnect = screen.actions().handleCloseSessionTab

  screen.transition({ state: 'connected', generation: 2, connectedAt: 2_000 })

  expect(await beforeReconnect(a)).toBe(false)
  expect(screen.client.requests).toHaveLength(0)
  expect(screen.toasts).toEqual(["Couldn't close the tab. Try again."])

  expect(await closeAndReply(screen.actions().handleCloseSessionTab, screen.client, a)).toBe(true)
  expect(screen.toasts).toEqual(["Couldn't close the tab. Try again."])
})

it('settles an in-flight reply across a reconnect and keeps identity across drops', async () => {
  const a = terminalTab('a')
  const b = terminalTab('b')
  const screen = mountCloseActions([a, b], {
    state: 'connected',
    generation: 1,
    connectedAt: 1_000
  })
  const beforeDrop = screen.actions().handleCloseSessionTab

  screen.transition({ state: 'reconnecting' })
  expect(screen.actions().handleCloseSessionTab).toBe(beforeDrop)

  screen.transition({ state: 'connected' })
  const pending = screen.actions().handleCloseSessionTab(a)
  expect(screen.client.requests).toHaveLength(1)

  screen.transition({ state: 'connected', generation: 2, connectedAt: 2_000 })
  const request = screen.client.requests[0]
  let closed = false
  await act(async () => {
    request?.resolve(rpcSuccess('1', { closed: true, retirementConfirmed: true }))
    closed = await pending
  })

  expect(closed).toBe(true)
  expect(screen.toasts).toEqual([])
  expect(screen.tabsRef.current.map((tab) => tab.id)).toEqual(['b'])
})
