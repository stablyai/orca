import { vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileSessionPanelRouteActionsModel } from './use-mobile-session-panel-route-actions'

/** A bot's home route as useRouteBot reads it, listed under the host key `host-1`. */
export function makeRouteBot() {
  // A string, as a host may name an agent this build can't.
  const agent: string = 'claude'
  return {
    bot: {
      id: 'bot-1',
      name: 'Helper',
      agent,
      chatSessionId: 'chat-1',
      paused: false
    },
    avatar: null,
    needsYou: 0,
    listStatus: null,
    activity: null,
    refresh: vi.fn(),
    hostKey: 'host-1'
  }
}

export function makeClient(sendRequest: RpcClient['sendRequest']): RpcClient {
  return {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    getLastInboundAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

/** The route scope useMobileSessionBot reads, on host `host-1`. */
export function makeBotScope(overrides: {
  worktreeId: string
  handlePanelTap: ReturnType<typeof vi.fn>
  setActivePanel?: ReturnType<typeof vi.fn>
  client?: RpcClient | null
  canDockPanel?: boolean
  getSendCompletionGeneration?: () => number
  showCreateTabDrawer?: boolean
}): MobileSessionPanelRouteActionsModel {
  const scope: Partial<Record<keyof MobileSessionPanelRouteActionsModel, unknown>> = {
    hostId: 'host-1',
    client: overrides.client ?? null,
    connState: 'connected',
    worktreeId: overrides.worktreeId,
    isFolderWorkspaceRoute: true,
    visibleTabs: [],
    pendingSelectionRef: { current: null },
    fetchSessionTabs: vi.fn(async () => {}),
    showToast: vi.fn(),
    getSendCompletionGeneration: overrides.getSendCompletionGeneration ?? (() => 0),
    showCreateTabDrawer: overrides.showCreateTabDrawer ?? false,
    canDockPanel: overrides.canDockPanel ?? false,
    activePanel: null,
    setActivePanel: overrides.setActivePanel ?? vi.fn(),
    handlePanelTap: overrides.handlePanelTap
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies every property read by useMobileSessionBot.
  return scope as MobileSessionPanelRouteActionsModel
}
