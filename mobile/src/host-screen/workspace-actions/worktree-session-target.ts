import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { paneQuery } from '../../session/session-pane-intent'

/** The session route a list open navigates to: its host, name, pane and, for a child, its transcript. */
export function worktreeSessionTarget(
  hostId: string | undefined,
  routeHost: string | undefined,
  item: { worktreeId: string; displayName?: string; repo: string },
  paneKey?: string,
  transcriptAgentId?: string
): string {
  // Use an empty missing hostId: the shell refuses /h//session, whereas the string undefined would name an accepted host.
  const executionHost = routeHost ? `&executionHost=${encodeURIComponent(routeHost)}` : ''
  const pane = paneQuery(paneKey, transcriptAgentId)
  return `/h/${encodeURIComponent(hostId ?? '')}/session/${encodeURIComponent(item.worktreeId)}?name=${encodeURIComponent(item.displayName || item.repo)}${executionHost}${pane}&${BRIDGE_OPEN_INTENT_ROUTE_PARAM}=1`
}
