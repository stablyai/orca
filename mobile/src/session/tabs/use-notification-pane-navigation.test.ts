import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BridgeRpcClient } from '../../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import type { BridgeInitRoute } from '../../mobile-web-shell/bridge/protocol/bridge-init-route'
import { WorkspaceExecutionHostContext } from '../../navigation/workspace-execution-host'
import { RpcClientProvider } from '../../transport/connection/client-context.web'
import { SESSION_PANE_INTENT_PARAM } from '../session-pane-intent'
import type { MobileSessionTab } from './mobile-session-tabs'
import { useNotificationPaneNavigation } from './use-notification-pane-navigation'

let mockLocalSearchParams: Record<string, string | undefined> = {}
const mockSetParams = vi.fn()

vi.mock('expo-router', () => ({
  useLocalSearchParams: () => mockLocalSearchParams,
  useNavigation: () => ({ setParams: mockSetParams })
}))

function createFakeBridgeClient(initialRoute: BridgeInitRoute | null) {
  let route = initialRoute
  const routeListeners = new Set<(next: BridgeInitRoute | null) => void>()
  const clearRouteParam = vi.fn(() => true)
  const notifyPaneTargetApplied = vi.fn(() => true)
  const client = {
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    getActivePath: () => null,
    getPendingPath: () => null,
    getRelayHostReachability: () => null,
    onStateChange: () => () => {},
    onConnectionPathChange: () => () => {},
    getShellSession: () => (route ? { route } : null),
    onRouteUpdate: (listener: (next: BridgeInitRoute | null) => void) => {
      routeListeners.add(listener)
      return () => routeListeners.delete(listener)
    },
    clearRouteParam,
    notifyPaneTargetApplied
  } as unknown as BridgeRpcClient
  return {
    client,
    clearRouteParam,
    notifyPaneTargetApplied,
    emitRoute: (next: BridgeInitRoute | null) => {
      route = next
      for (const listener of routeListeners) {
        listener(next)
      }
    }
  }
}

const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = `tab-1:${LEAF_ID}`

const TERM_TAB: MobileSessionTab = {
  type: 'terminal',
  id: 'tab-1',
  parentTabId: 'tab-1',
  leafId: LEAF_ID,
  title: 'zsh',
  terminal: 'term_1',
  isActive: true
}

describe('useNotificationPaneNavigation pane selection acknowledgement', () => {
  afterEach(() => {
    mockLocalSearchParams = {}
    mockSetParams.mockReset()
  })

  it('clears paneKey with intent on receipt, waits for terminal inventory, and acknowledges only after selecting the pane (including repeats)', () => {
    const bridge = createFakeBridgeClient({
      pathname: '/h/host-a/session/wt-1',
      params: { paneKey: PANE_KEY, [SESSION_PANE_INTENT_PARAM]: 'intent-1' }
    })
    const switchSessionTab = vi.fn()

    function Harness(props: { tabs: MobileSessionTab[]; loaded: boolean }) {
      useNotificationPaneNavigation({
        sessionTabs: props.tabs,
        terminalsLoaded: props.loaded,
        switchSessionTab,
        worktreeId: 'wt-1'
      })
      return null
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(
            WorkspaceExecutionHostContext.Provider,
            { value: 'runtime:env-1' },
            createElement(Harness, { tabs: [], loaded: false })
          )
        )
      )
    })

    // Clears route param carrying original intent on receipt, but does NOT acknowledge before inventory loads.
    expect(bridge.clearRouteParam).toHaveBeenCalledWith('paneKey', PANE_KEY, 'intent-1')
    expect(switchSessionTab).not.toHaveBeenCalled()
    expect(bridge.notifyPaneTargetApplied).not.toHaveBeenCalled()

    // Inventory loaded without the requested pane: still does NOT acknowledge.
    act(() => {
      renderer.update(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(
            WorkspaceExecutionHostContext.Provider,
            { value: 'runtime:env-1' },
            createElement(Harness, { tabs: [], loaded: true })
          )
        )
      )
    })
    expect(switchSessionTab).not.toHaveBeenCalled()
    expect(bridge.notifyPaneTargetApplied).not.toHaveBeenCalled()

    // Requested pane appears: selects it and acknowledges with worktreeId, paneKey, paneIntent, and executionHost.
    act(() => {
      renderer.update(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(
            WorkspaceExecutionHostContext.Provider,
            { value: 'runtime:env-1' },
            createElement(Harness, { tabs: [TERM_TAB], loaded: true })
          )
        )
      )
    })
    expect(switchSessionTab).toHaveBeenCalledTimes(1)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      paneKey: PANE_KEY,
      paneIntent: 'intent-1',
      executionHost: 'runtime:env-1'
    })

    // Second request targeting the same already-selected pane with a new intent acknowledges intent-2.
    act(() => {
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: { paneKey: PANE_KEY, [SESSION_PANE_INTENT_PARAM]: 'intent-2' }
      })
    })
    expect(bridge.clearRouteParam).toHaveBeenLastCalledWith('paneKey', PANE_KEY, 'intent-2')
    expect(switchSessionTab).toHaveBeenCalledTimes(2)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenLastCalledWith({
      worktreeId: 'wt-1',
      paneKey: PANE_KEY,
      paneIntent: 'intent-2',
      executionHost: 'runtime:env-1'
    })

    act(() => {
      renderer.unmount()
    })
  })
})
