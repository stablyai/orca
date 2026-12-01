import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobileSessionTabSubscription } from '../../../construction/runtime-identity-state'
import { projectSessionTabAgentStatus } from './session-tab-agent-status-projection'
import {
  projectSessionTabBrowserPlacements,
  type ClientHostedPageHosts
} from './session-tab-browser-placement-projection'
import { projectSessionTabFileHosts } from './session-tab-file-host-projection'

function narrowSnapshotToAgentSessions(
  snapshot: RuntimeMobileSessionTabsResult
): RuntimeMobileSessionTabsResult {
  const tabs = snapshot.tabs.filter((tab) => tab.type === 'agent-session')
  const visibleIds = new Set(tabs.map((tab) => tab.id))
  const projectedTabGroups = snapshot.tabGroups
    ?.map((group) => ({
      ...group,
      tabOrder: group.tabOrder.filter((id) => visibleIds.has(id)),
      activeTabId:
        group.activeTabId && visibleIds.has(group.activeTabId) ? group.activeTabId : null,
      recentTabIds: group.recentTabIds?.filter((id) => visibleIds.has(id))
    }))
    .filter((group) => group.tabOrder.length > 0)
  const {
    tabGroupLayout: _layout,
    retiredTerminalSurfaces: _retiredTerminals,
    clientHostedPagesUnreconciled: _unreconciledPages,
    tabGroups: _tabGroups,
    ...rest
  } = snapshot
  return {
    ...rest,
    activeTabId: visibleIds.has(snapshot.activeTabId ?? '') ? snapshot.activeTabId : null,
    activeTabType:
      snapshot.activeTabId && visibleIds.has(snapshot.activeTabId) ? snapshot.activeTabType : null,
    activeGroupId:
      snapshot.activeGroupId &&
      projectedTabGroups?.some((group) => group.id === snapshot.activeGroupId)
        ? snapshot.activeGroupId
        : (projectedTabGroups?.[0]?.id ?? null),
    tabs,
    ...(projectedTabGroups !== undefined ? { tabGroups: projectedTabGroups } : {})
  }
}

export function projectSessionTabsForClient(
  snapshot: RuntimeMobileSessionTabsResult,
  clientKind: 'mobile' | 'runtime' | undefined,
  clientCapabilities: Parameters<typeof projectSessionTabAgentStatus>[2],
  hosts: ClientHostedPageHosts
): RuntimeMobileSessionTabsResult {
  return projectSessionTabBrowserPlacements(
    projectSessionTabFileHosts(
      projectSessionTabAgentStatus(snapshot, clientKind, clientCapabilities),
      clientKind
    ),
    clientCapabilities,
    hosts
  )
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
