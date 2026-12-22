// A server tab its session.tabs lists no row for (a combined diff, a virtual view) closes on that
// server's layout: session.tabs.close answers tab_not_found and the frames draw the tab again.

import { sessionTabsListNoRow } from '../../../../../shared/workspace-layout/published-layout/session-tabs-rowless-tabs'
import { serverLayoutApplyRoute } from './server-layout-apply-routes'

/** Whether the server's frames hold this tab and only its layout can close it. */
export function closesOnServerLayout(
  environmentId: string,
  worktreeId: string,
  desktopTabId: string
): boolean {
  const route = serverLayoutApplyRoute(environmentId, worktreeId)
  const serverTabId = route?.serverTabId(desktopTabId)
  if (!serverTabId) {
    return false
  }
  const layout = route?.serverLayout?.()
  const tab = layout?.tabs.find((candidate) => candidate.id === serverTabId)
  if (!layout || !tab) {
    return false
  }
  if (tab.kind === 'room') {
    return true
  }
  if (
    tab.kind === 'browser' &&
    layout.browserTabs.some(
      (entry) => entry.id === tab.entityId && entry.clientHost?.desktopOnly === true
    )
  ) {
    return true
  }
  return sessionTabsListNoRow(tab, layout)
}
