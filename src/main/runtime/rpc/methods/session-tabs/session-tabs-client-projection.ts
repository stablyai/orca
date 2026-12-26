import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { projectAgentSessionTabsSnapshot } from '../../../../../shared/remote-runtime/session-graph/agent-session-tabs-projection'
import type { MobileSessionTabSubscription } from '../../../construction/mobile-session-tab-subscription'
import { projectSessionTabAgentStatus } from './session-tab-agent-status-projection'
import {
  projectSessionTabBrowserPlacements,
  type ClientHostedPageHosts
} from './session-tab-browser-placement-projection'
import { projectSessionTabFileHosts } from '../../../../../shared/remote-runtime/session-graph/session-tab-file-host-projection'
import { BROWSER_CLIENT_PAGE_ROWS_CLIENT_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'

function narrowSnapshotToAgentSessions(
  snapshot: RuntimeMobileSessionTabsResult
): RuntimeMobileSessionTabsResult {
  const {
    retiredTerminalSurfaces: _retiredTerminals,
    closedTerminalSurfaces: _closedTerminals,
    clientHostedPagesUnreconciled: _unreconciledPages,
    ...projected
  } = projectAgentSessionTabsSnapshot(snapshot)
  return projected
}

export function projectSessionTabsForClient(
  snapshot: RuntimeMobileSessionTabsResult,
  clientKind: 'mobile' | 'runtime' | undefined,
  clientCapabilities: Parameters<typeof projectSessionTabAgentStatus>[2],
  hosts: ClientHostedPageHosts,
  /** Another person's list: each of their pages is shown where it renders, never the page itself,
   *  since it is on their computer. No client asked for `person` before this read did. */
  watched = false
): RuntimeMobileSessionTabsResult {
  if (watched && !clientCapabilities?.includes(BROWSER_CLIENT_PAGE_ROWS_CLIENT_CAPABILITY)) {
    clientCapabilities = [...(clientCapabilities ?? []), BROWSER_CLIENT_PAGE_ROWS_CLIENT_CAPABILITY]
  }
  // A hidden active chat needs a replacement from rows that survive the other visibility filters.
  const projectChatLast = clientKind === 'runtime' && snapshot.activeTabType === 'agent-session'
  const agentProjected = projectChatLast
    ? snapshot
    : projectSessionTabAgentStatus(snapshot, clientKind, clientCapabilities)
  const visible = projectSessionTabBrowserPlacements(
    projectSessionTabFileHosts(agentProjected, clientKind),
    clientCapabilities,
    hosts
  )
  return projectChatLast
    ? projectSessionTabAgentStatus(visible, clientKind, clientCapabilities)
    : visible
}

/** Desktops show chat status from the status feed, never from tabs[].chatStatus; its freshness
 *  stamps alone would turn version-only frames into full desktop reconciles. Phones keep it.
 *  Chat-scoped streams also drop non-chat tabs before projection and delta encoding. */
export function projectSessionTabsForInventoryStream(
  snapshot: RuntimeMobileSessionTabsResult,
  clientKind: 'mobile' | 'runtime' | undefined,
  clientCapabilities: Parameters<typeof projectSessionTabAgentStatus>[2],
  hosts: ClientHostedPageHosts,
  scope?: MobileSessionTabSubscription['scope']
): RuntimeMobileSessionTabsResult {
  const scoped = scope === 'agent-sessions' ? narrowSnapshotToAgentSessions(snapshot) : snapshot
  const projected = projectSessionTabsForClient(scoped, clientKind, clientCapabilities, hosts)
  if (
    clientKind === 'mobile' ||
    !projected.tabs.some((tab) => tab.type === 'agent-session' && tab.chatStatus)
  ) {
    return projected
  }
  return {
    ...projected,
    tabs: projected.tabs.map((tab) => {
      if (tab.type !== 'agent-session' || !tab.chatStatus) {
        return tab
      }
      const { chatStatus: _phoneOnly, ...desktop } = tab
      return desktop
    })
  }
}
