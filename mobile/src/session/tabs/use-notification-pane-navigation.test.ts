import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/structured-agent-session-projection'
import type { BridgeRpcClient } from '../../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import type { BridgeInitRoute } from '../../mobile-web-shell/bridge/protocol/bridge-init-route'
import { WorkspaceExecutionHostContext } from '../../navigation/workspace-execution-host'
import { RpcClientProvider } from '../../transport/connection/client-context.web'
import {
  SESSION_PANE_CANCELLED_INTENT_PARAM,
  SESSION_PANE_INTENT_PARAM
} from '../session-pane-intent'
import type { MobileSessionTab } from './mobile-session-tabs'
import { useNotificationPaneNavigation } from './use-notification-pane-navigation'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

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

const AGENT_SESSION_ID = '22222222-2222-4222-8222-222222222222'
const AGENT_PANE_KEY = chatPaneKey(AGENT_SESSION_ID)
const AGENT_TAB: MobileSessionTab = {
  type: 'agent-session',
  id: 'agent-tab-1',
  sessionId: AGENT_SESSION_ID,
  agent: 'claude',
  title: 'Claude',
  isActive: false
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

  it('acknowledges native-session opens only after selection succeeds, never on failure or supersession', async () => {
    const bridge = createFakeBridgeClient({
      pathname: '/h/host-a/session/wt-1',
      params: { paneKey: AGENT_PANE_KEY, [SESSION_PANE_INTENT_PARAM]: 'intent-agent-1' }
    })
    const switchSessionTab = vi.fn()
    const firstOpen = createDeferred<boolean>()
    const secondOpen = createDeferred<boolean>()
    const thirdOpen = createDeferred<boolean>()
    const openNativeSession = vi
      .fn()
      .mockReturnValueOnce(firstOpen.promise)
      .mockReturnValueOnce(secondOpen.promise)
      .mockReturnValueOnce(thirdOpen.promise)

    function Harness(props: { tabs: MobileSessionTab[]; loaded: boolean }) {
      useNotificationPaneNavigation({
        sessionTabs: props.tabs,
        terminalsLoaded: props.loaded,
        connState: 'connected',
        switchSessionTab,
        worktreeId: 'wt-1',
        openNativeSession
      })
      return null
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(Harness, { tabs: [AGENT_TAB], loaded: true })
        )
      )
    })

    // 1. In-flight native open must not acknowledge before completion.
    expect(openNativeSession).toHaveBeenCalledTimes(1)
    expect(bridge.notifyPaneTargetApplied).not.toHaveBeenCalled()

    // Failed native open must not acknowledge.
    await act(async () => {
      firstOpen.resolve(false)
      await Promise.resolve()
    })
    expect(bridge.notifyPaneTargetApplied).not.toHaveBeenCalled()

    // 2. Structured session not in tab inventory: superseded before resolve must not acknowledge.
    const missingSessionId = '33333333-3333-4333-8333-333333333333'
    const missingPaneKey = chatPaneKey(missingSessionId)
    act(() => {
      renderer.update(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(Harness, { tabs: [TERM_TAB], loaded: true })
        )
      )
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: {
          paneKey: missingPaneKey,
          [SESSION_PANE_INTENT_PARAM]: 'intent-superseded'
        }
      })
    })
    expect(openNativeSession).toHaveBeenCalledTimes(2)
    expect(bridge.notifyPaneTargetApplied).not.toHaveBeenCalled()

    // Newer terminal request arrives while native open is still in flight.
    act(() => {
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: { paneKey: PANE_KEY, [SESSION_PANE_INTENT_PARAM]: 'intent-winner' }
      })
    })
    expect(switchSessionTab).toHaveBeenCalledTimes(1)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledTimes(1)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenLastCalledWith({
      worktreeId: 'wt-1',
      paneKey: PANE_KEY,
      paneIntent: 'intent-winner'
    })

    // Late resolution of superseded native open must not send stale ack.
    await act(async () => {
      secondOpen.resolve(true)
      await Promise.resolve()
    })
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledTimes(1)

    // 3. Successful native open acknowledges once resolved true.
    act(() => {
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: {
          paneKey: missingPaneKey,
          [SESSION_PANE_INTENT_PARAM]: 'intent-agent-ok'
        }
      })
    })
    expect(openNativeSession).toHaveBeenCalledTimes(3)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledTimes(1)
    await act(async () => {
      thirdOpen.resolve(true)
      await Promise.resolve()
    })
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledTimes(2)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenLastCalledWith({
      worktreeId: 'wt-1',
      paneKey: missingPaneKey,
      paneIntent: 'intent-agent-ok'
    })

    act(() => {
      renderer.unmount()
    })
  })

  it('deduplicates replayed paneKey/intent across route clears while applying new intents', () => {
    const bridge = createFakeBridgeClient({
      pathname: '/h/host-a/session/wt-1',
      params: { paneKey: PANE_KEY, [SESSION_PANE_INTENT_PARAM]: 'intent-1' }
    })
    const switchSessionTab = vi.fn()

    function Harness() {
      useNotificationPaneNavigation({
        sessionTabs: [TERM_TAB],
        terminalsLoaded: true,
        switchSessionTab,
        worktreeId: 'wt-1'
      })
      return null
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(RpcClientProvider, { client: bridge.client }, createElement(Harness))
      )
    })
    expect(switchSessionTab).toHaveBeenCalledTimes(1)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledTimes(1)

    // Route clears paneKey while keeping paneIntent.
    act(() => {
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: { [SESSION_PANE_INTENT_PARAM]: 'intent-1' }
      })
    })

    // Replayed A/intent-1 after clear repairs the clear but must not re-select the pane.
    act(() => {
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: { paneKey: PANE_KEY, [SESSION_PANE_INTENT_PARAM]: 'intent-1' }
      })
    })
    expect(bridge.clearRouteParam).toHaveBeenLastCalledWith('paneKey', PANE_KEY, 'intent-1')
    expect(switchSessionTab).toHaveBeenCalledTimes(1)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledTimes(1)

    // Fresh intent for the same paneKey applies and acknowledges.
    act(() => {
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: { paneKey: PANE_KEY, [SESSION_PANE_INTENT_PARAM]: 'intent-2' }
      })
    })
    expect(switchSessionTab).toHaveBeenCalledTimes(2)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenLastCalledWith({
      worktreeId: 'wt-1',
      paneKey: PANE_KEY,
      paneIntent: 'intent-2'
    })

    act(() => {
      renderer.unmount()
    })
  })

  it('invalidates retained requests on explicit intent cancellation while keeping ordinary receipt clears waiting for inventory', () => {
    const bridge = createFakeBridgeClient({
      pathname: '/h/host-a/session/wt-1',
      params: { paneKey: PANE_KEY, [SESSION_PANE_INTENT_PARAM]: 'intent-exp' }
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
          createElement(Harness, { tabs: [], loaded: false })
        )
      )
    })

    // Ordinary receipt clear preserves the retained request while waiting for inventory.
    act(() => {
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: { [SESSION_PANE_INTENT_PARAM]: 'intent-exp' }
      })
    })

    // Explicit intent cancellation invalidates the retained request.
    act(() => {
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: {
          [SESSION_PANE_INTENT_PARAM]: 'intent-exp',
          [SESSION_PANE_CANCELLED_INTENT_PARAM]: 'intent-exp'
        }
      })
    })

    // Inventory arrives after cancellation: expired pane must NOT be selected or acknowledged.
    act(() => {
      renderer.update(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(Harness, { tabs: [TERM_TAB], loaded: true })
        )
      )
    })
    expect(switchSessionTab).not.toHaveBeenCalled()
    expect(bridge.notifyPaneTargetApplied).not.toHaveBeenCalled()

    // Non-cancelled request still waits across an ordinary receipt clear and applies when inventory loads.
    act(() => {
      renderer.update(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(Harness, { tabs: [], loaded: false })
        )
      )
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: { paneKey: PANE_KEY, [SESSION_PANE_INTENT_PARAM]: 'intent-valid' }
      })
      bridge.emitRoute({
        pathname: '/h/host-a/session/wt-1',
        params: { [SESSION_PANE_INTENT_PARAM]: 'intent-valid' }
      })
    })
    expect(switchSessionTab).not.toHaveBeenCalled()
    act(() => {
      renderer.update(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(Harness, { tabs: [TERM_TAB], loaded: true })
        )
      )
    })
    expect(switchSessionTab).toHaveBeenCalledTimes(1)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      paneKey: PANE_KEY,
      paneIntent: 'intent-valid'
    })

    act(() => {
      renderer.unmount()
    })
  })
})
