import { AgentOwnTabs } from '../../browser/agent-tabs/agent-own-tabs'

/** The browser part of a dispatcher's fake runtime: no paired desktop runs a page, so each call runs here. */
export const noClientBrowserPages = {
  agentOwnTabs: new AgentOwnTabs(),
  browserRpcRouting: {
    routeToClientPages: async () => ({ handled: false as const }),
    routeToDesktopBridge: async () => ({ handled: false as const })
  }
}
