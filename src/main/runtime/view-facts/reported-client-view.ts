import type { ReportedWorkspaceView } from '#shared/workspace-layout/workspace-layout-reported-view'
import type { SessionTabEditsDeps } from '../session-tabs/session-tab-edits-contract'

/** A paired desktop's `layout.reportView`: its reports count until its view or connection closes. */
export function reportClientView(
  { window, events, tabs }: Pick<SessionTabEditsDeps, 'window' | 'events' | 'tabs'>,
  connectionId: string,
  activeGroupByWorkspace: Readonly<Record<string, string | null>>,
  viewByWorkspace?: Readonly<Record<string, ReportedWorkspaceView>>,
  refresh = false,
  viewId?: string,
  closed = false,
  liveViewIds?: readonly string[]
): void {
  const { views } = window.graphAuthority.publishers
  if (closed) {
    const affected = views.dropClientView(connectionId, viewId)
    if (affected.length > 0) {
      tabs.mainOwnedViewReported(affected)
    }
    return
  }
  const beforeReport = views.changeCursor
  const isFirst = views.reportFromClient(
    connectionId,
    activeGroupByWorkspace,
    viewByWorkspace,
    refresh,
    viewId,
    liveViewIds
  )
  if (isFirst) {
    events.subscriptions.register(
      `layout-view:${connectionId}`,
      () => tabs.mainOwnedViewReported(views.dropClient(connectionId)),
      connectionId
    )
  }
  tabs.mainOwnedViewReported(
    views.changedWorkspacesSince(beforeReport) ??
      new Set([...Object.keys(activeGroupByWorkspace), ...Object.keys(viewByWorkspace ?? {})])
  )
}
