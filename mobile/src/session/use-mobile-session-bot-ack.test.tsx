import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botItemPaneKey } from '../../../src/shared/bots/bot-notification-pane-keys'
import {
  BOT_ITEMS_OPEN_PANE_KEY,
  botItemsPageKey,
  usePublishBotItemsPage,
  type BotItemsPageHost
} from '../bots/bot-items-page-host'
import type { BridgeRpcClient } from '../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import type { BridgeInitRoute } from '../mobile-web-shell/bridge/protocol/bridge-init-route'
import { WorkspaceExecutionHostContext } from '../navigation/workspace-execution-host'
import { RpcClientProvider } from '../transport/connection/client-context.web'
import { makeBotScope, makeRouteBot } from './mobile-session-bot.test-fixture'
import {
  SESSION_PANE_CANCELLED_INTENT_PARAM,
  SESSION_PANE_INTENT_PARAM
} from './session-pane-intent'
import { useMobileSessionBot } from './use-mobile-session-bot'
import type { MobileSessionPanelRouteActionsModel } from './use-mobile-session-panel-route-actions'

let mockRouteBot: ReturnType<typeof makeRouteBot> | null = null

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))

vi.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({ setParams: vi.fn() })
}))

vi.mock('../platform/haptics/haptics', () => ({ triggerError: vi.fn() }))
vi.mock('../bots/MobileBotAvatar', () => ({ MobileBotAvatar: () => null }))
vi.mock('../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('../bots/use-route-bot', () => ({ useRouteBot: () => mockRouteBot }))
vi.mock('../worktree/execution-hosts/use-workspace-client', () => ({
  useRouteCapability: () => true
}))
vi.mock('../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: 'update' })
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? _key
}))
vi.mock('./use-open-mobile-session', () => ({ useOpenMobileSession: () => vi.fn() }))

function createFakeBridgeClient(initialRoute: BridgeInitRoute | null) {
  let route = initialRoute
  const listeners = new Set<(next: BridgeInitRoute | null) => void>()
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
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    clearRouteParam,
    notifyPaneTargetApplied
  } as unknown as BridgeRpcClient
  return {
    client,
    notifyPaneTargetApplied,
    emitRoute: (next: BridgeInitRoute | null) => {
      route = next
      for (const listener of listeners) {
        listener(next)
      }
    }
  }
}

const mounted: ReactTestRenderer[] = []

function mount(element: ReturnType<typeof createElement>): ReactTestRenderer {
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(element)
  })
  mounted.push(renderer)
  return renderer
}

function Harness({
  scope,
  publishedHost,
  executionHost
}: {
  scope: MobileSessionPanelRouteActionsModel
  publishedHost: BotItemsPageHost | null
  executionHost?: string
}) {
  useMobileSessionBot(scope)
  usePublishBotItemsPage(
    botItemsPageKey(scope.hostId ?? '', scope.worktreeId, executionHost),
    publishedHost
  )
  return null
}

afterEach(() => {
  while (mounted.length > 0) {
    const renderer = mounted.pop()!
    act(() => renderer.unmount())
  }
  mockRouteBot = null
})

describe('useMobileSessionBot pane acknowledgement timing', () => {
  it('defers pane-target-applied for queued Items requests until published, and acknowledges immediately when docked', () => {
    mockRouteBot = makeRouteBot()
    const itemPaneKey = botItemPaneKey('item-uid-1')
    const bridge = createFakeBridgeClient({
      pathname: '/h/host-1/session/wt-1',
      params: { paneKey: itemPaneKey, [SESSION_PANE_INTENT_PARAM]: 'intent-item-1' }
    })
    const handlePanelTap = vi.fn()
    const setActivePanel = vi.fn()
    const scope = makeBotScope({ worktreeId: 'wt-1', handlePanelTap, setActivePanel })

    const r = mount(
      createElement(
        RpcClientProvider,
        { client: bridge.client },
        createElement(
          WorkspaceExecutionHostContext.Provider,
          { value: 'runtime:env-1' },
          createElement(Harness, {
            scope,
            publishedHost: null,
            executionHost: 'runtime:env-1'
          })
        )
      )
    )

    // Neither canDockPanel nor published is true: queued in waiting.current, must NOT acknowledge yet.
    expect(handlePanelTap).not.toHaveBeenCalled()
    expect(bridge.notifyPaneTargetApplied).not.toHaveBeenCalled()

    // Once host publishes, the queued item opens AND sends pane-target-applied with original intent/executionHost.
    act(() => {
      r.update(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(
            WorkspaceExecutionHostContext.Provider,
            { value: 'runtime:env-1' },
            createElement(Harness, {
              scope: { ...scope },
              publishedHost: () => null,
              executionHost: 'runtime:env-1'
            })
          )
        )
      )
    })
    expect(handlePanelTap).toHaveBeenCalledTimes(1)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledTimes(1)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      paneKey: itemPaneKey,
      paneIntent: 'intent-item-1',
      executionHost: 'runtime:env-1'
    })

    // Immediate docked path acknowledges right away when BOT_ITEMS_OPEN_PANE_KEY arrives.
    act(() => {
      r.update(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(
            WorkspaceExecutionHostContext.Provider,
            { value: 'runtime:env-1' },
            createElement(Harness, {
              scope: { ...scope, canDockPanel: true },
              publishedHost: null,
              executionHost: 'runtime:env-1'
            })
          )
        )
      )
      bridge.emitRoute({
        pathname: '/h/host-1/session/wt-1',
        params: {
          paneKey: BOT_ITEMS_OPEN_PANE_KEY,
          [SESSION_PANE_INTENT_PARAM]: 'intent-items-docked'
        }
      })
    })
    expect(setActivePanel).toHaveBeenCalledWith('items')
    expect(bridge.notifyPaneTargetApplied).toHaveBeenCalledTimes(2)
    expect(bridge.notifyPaneTargetApplied).toHaveBeenLastCalledWith({
      worktreeId: 'wt-1',
      paneKey: BOT_ITEMS_OPEN_PANE_KEY,
      paneIntent: 'intent-items-docked',
      executionHost: 'runtime:env-1'
    })
  })

  it('drops a queued Items request without opening or acknowledging if cancelled before publish', () => {
    mockRouteBot = makeRouteBot()
    const bridge = createFakeBridgeClient({
      pathname: '/h/host-1/session/wt-1',
      params: {
        paneKey: BOT_ITEMS_OPEN_PANE_KEY,
        [SESSION_PANE_INTENT_PARAM]: 'intent-cancelled-items'
      }
    })
    const handlePanelTap = vi.fn()
    const scope = makeBotScope({ worktreeId: 'wt-1', handlePanelTap })

    const r = mount(
      createElement(
        RpcClientProvider,
        { client: bridge.client },
        createElement(Harness, { scope, publishedHost: null })
      )
    )
    expect(handlePanelTap).not.toHaveBeenCalled()
    expect(bridge.notifyPaneTargetApplied).not.toHaveBeenCalled()

    // Explicit intent cancellation arrives before the page host publishes.
    act(() => {
      bridge.emitRoute({
        pathname: '/h/host-1/session/wt-1',
        params: {
          [SESSION_PANE_INTENT_PARAM]: 'intent-cancelled-items',
          [SESSION_PANE_CANCELLED_INTENT_PARAM]: 'intent-cancelled-items'
        }
      })
    })

    // Later publish must neither open the cancelled Items list nor send pane-target-applied.
    act(() => {
      r.update(
        createElement(
          RpcClientProvider,
          { client: bridge.client },
          createElement(Harness, { scope: { ...scope }, publishedHost: () => null })
        )
      )
    })
    expect(handlePanelTap).not.toHaveBeenCalled()
    expect(bridge.notifyPaneTargetApplied).not.toHaveBeenCalled()
  })
})
