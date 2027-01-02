import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import {
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PAGE_ROWS_CLIENT_CAPABILITY
} from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import type { ClientHostedBrowserRow } from '../../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import type {
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsResult
} from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  sessionTabTopLevelId,
  withoutSessionTabs
} from '../../../../../shared/remote-runtime/session-graph/session-tabs-without'

function clientCanObserveClientHostedBrowserPages(
  clientCapabilities: readonly RuntimeCapability[] | undefined
): boolean {
  return clientCapabilities?.includes(BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY) === true
}

export type ClientHostedPageHosts = {
  /** The row this server's own window shows for a client-placed page. */
  describeClientHostedBrowserPage(browserPageId: string): ClientHostedBrowserRow | undefined
}

export function projectSessionTabBrowserPlacements(
  payload: RuntimeMobileSessionTabsResult,
  clientCapabilities: readonly RuntimeCapability[] | undefined,
  hosts: ClientHostedPageHosts
): RuntimeMobileSessionTabsResult {
  if (clientCanObserveClientHostedBrowserPages(clientCapabilities)) {
    return payload
  }
  const clientPlacedIds = new Set(
    payload.tabs
      .filter((tab) => tab.type === 'browser' && tab.placement?.kind === 'client')
      .map((tab) => tab.id)
  )
  if (clientPlacedIds.size === 0) {
    return payload
  }
  if (!clientCapabilities?.includes(BROWSER_CLIENT_PAGE_ROWS_CLIENT_CAPABILITY)) {
    return withoutSessionTabs(payload, clientPlacedIds)
  }
  return {
    ...payload,
    tabs: payload.tabs.map((tab) => {
      if (tab.type !== 'browser' || !clientPlacedIds.has(tab.id)) {
        return tab
      }
      const row = tab.browserPageId
        ? hosts.describeClientHostedBrowserPage(tab.browserPageId)
        : undefined
      return {
        ...tab,
        clientHost: {
          deviceName: row?.hostDeviceName ?? null,
          ...(row?.hostAbsent ? { offline: true as const } : {})
        }
      }
    })
  }
}

export function assertProjectedSessionTabVisible(
  snapshot: RuntimeMobileSessionTabsResult,
  tabId: string
): void {
  if (!resolveProjectedTopLevelTabId(snapshot, tabId)) {
    throw new Error('tab_not_found')
  }
}

export function translateProjectedSessionTabMove(
  raw: RuntimeMobileSessionTabsResult,
  projected: RuntimeMobileSessionTabsResult,
  move: RuntimeMobileSessionTabMove
): RuntimeMobileSessionTabMove {
  const tabId = resolveProjectedTopLevelTabId(projected, move.tabId)
  if (!tabId) {
    throw new Error('tab_not_found')
  }
  const visibleTarget = projected.tabGroups?.find((group) => group.id === move.targetGroupId)
  const rawTarget = raw.tabGroups?.find((group) => group.id === move.targetGroupId)
  if (!visibleTarget || !rawTarget) {
    throw new Error('target_group_not_found')
  }
  if (move.kind === 'split') {
    return { ...move, tabId }
  }
  // Rows only this viewer sees are in no saved order, so neither an order nor an index may count them.
  const viewerOnly = new Set(
    raw.tabs.flatMap((tab) => (tab.type === 'agent-session' && tab.viewerOnly ? [tab.id] : []))
  )
  if (move.kind === 'move-to-group') {
    return {
      ...move,
      tabId,
      ...(move.index === undefined
        ? {}
        : {
            index: translateProjectedInsertionIndex(
              rawTarget,
              visibleTarget,
              move.index,
              viewerOnly
            )
          })
    }
  }
  assertExactVisibleOrder(visibleTarget.tabOrder, move.tabOrder)
  const visibleIds = new Set(visibleTarget.tabOrder)
  let visibleIndex = 0
  const tabOrder = rawTarget.tabOrder.map((rawTabId) => {
    if (!visibleIds.has(rawTabId)) {
      return rawTabId
    }
    const next = move.tabOrder[visibleIndex]
    visibleIndex += 1
    return next!
  })
  return { ...move, tabId, tabOrder: tabOrder.filter((id) => !viewerOnly.has(id)) }
}

function resolveProjectedTopLevelTabId(
  snapshot: RuntimeMobileSessionTabsResult,
  tabId: string
): string | null {
  const tab = snapshot.tabs.find(
    (candidate) =>
      candidate.id === tabId ||
      (candidate.type === 'terminal' && candidate.parentTabId === tabId) ||
      (candidate.type === 'browser' && candidate.browserWorkspaceId === tabId)
  )
  return tab ? sessionTabTopLevelId(tab) : null
}

function translateProjectedInsertionIndex(
  raw: RuntimeMobileSessionTabGroup,
  projected: RuntimeMobileSessionTabGroup,
  requestedIndex: number,
  viewerOnly: ReadonlySet<string>
): number {
  const index = Math.max(0, Math.min(requestedIndex, projected.tabOrder.length))
  const rawIndex =
    index === projected.tabOrder.length
      ? raw.tabOrder.length
      : raw.tabOrder.indexOf(projected.tabOrder[index]!)
  if (rawIndex === -1) {
    throw new Error('invalid_tab_order')
  }
  return raw.tabOrder.slice(0, rawIndex).filter((id) => !viewerOnly.has(id)).length
}

function assertExactVisibleOrder(current: readonly string[], requested: readonly string[]): void {
  if (
    current.length !== requested.length ||
    new Set(requested).size !== requested.length ||
    requested.some((tabId) => !current.includes(tabId))
  ) {
    throw new Error('invalid_tab_order')
  }
}
