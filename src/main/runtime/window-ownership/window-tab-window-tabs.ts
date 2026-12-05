// What a tab window shows, for its title and the Window menu (T2b): its tabs in strip order and the one in front.

import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { activeGroupOf, claimedGroupsOf } from './window-group-commit'
import { layoutReaderOf } from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export type TabWindowTabs = {
  readonly ws: WorkspaceIdentity
  readonly tabIds: readonly string[]
  readonly activeTabId: string | undefined
}

export function tabWindowTabsOf(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string
): TabWindowTabs | undefined {
  const claims = claimedGroupsOf(state, windowKey)
  const first = claims[0]
  if (!first) {
    return undefined
  }
  const ws = workspaceIdentityOf(first.hostId, first.workspaceKey)
  const layout = layoutReaderOf(ports)(ws)
  if (!layout) {
    return { ws, tabIds: [], activeTabId: undefined }
  }
  const held = new Set(claims.map((claim) => claim.groupId))
  const tabIds = layout.groups.filter((group) => held.has(group.id)).flatMap((g) => g.tabOrder)
  const groupId = activeGroupOf(state, windowKey, layout)
  const saved = groupId ? ports.layout.activeTabOfGroup?.(ws, groupId) : undefined
  const front = layout.groups.find((group) => group.id === groupId)?.tabOrder[0]
  return {
    ws,
    tabIds,
    activeTabId: saved && tabIds.includes(saved) ? saved : (front ?? tabIds[0])
  }
}

/** A tab window is named after the tab it shows, so two tab windows of one workspace differ. */
export function tabWindowTitle(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  windowKey: string
): string | null {
  const shown = tabWindowTabsOf(state, ports, windowKey)
  return shown?.activeTabId ? (ports.layout.tabLabel?.(shown.ws, shown.activeTabId) ?? null) : null
}
