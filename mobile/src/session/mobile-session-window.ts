import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { sessionTabPaneKey } from '#shared/remote-runtime/session-graph/session-tab-pane-key'
import { stringifyRouteHref } from '../navigation/route-href'
import { SESSION_PANE_INTENT_PARAM, nextPaneIntent } from './session-pane-intent'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'

const SESSION_PATHNAME = '/h/[hostId]/session/[worktreeId]'

/** The current conversation, and its active tab when it names one, as a route another window can open. */
export function mobileSessionWindowRoute(args: {
  hostId: string
  worktreeId: string
  name?: string
  executionHost?: ExecutionHostId
  expectedPeerFingerprint?: string
  activeTab?: MobileSessionTab | null
}): string | null {
  if (!args.hostId || !args.worktreeId) {
    return null
  }
  const paneKey = sessionTabPaneKey(args.activeTab ?? null)
  return stringifyRouteHref({
    pathname: SESSION_PATHNAME,
    params: {
      hostId: args.hostId,
      worktreeId: args.worktreeId,
      ...(args.name ? { name: args.name } : {}),
      ...(args.executionHost ? { executionHost: args.executionHost } : {}),
      ...(args.expectedPeerFingerprint
        ? { expectedPeerFingerprint: args.expectedPeerFingerprint }
        : {}),
      ...(paneKey
        ? {
            paneKey,
            [SESSION_PANE_INTENT_PARAM]: nextPaneIntent(),
            [BRIDGE_OPEN_INTENT_ROUTE_PARAM]: '1'
          }
        : {})
    }
  })
}
