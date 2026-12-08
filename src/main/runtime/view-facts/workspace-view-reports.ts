// What each client last reported it shows of the workspaces main owns (in memory only). Precedence per
// workspace: the host window's report; another client's only when the host has no window or the window
// has not reported that workspace. Among those, a live report outranks a reconnect refresh, then the later wins.

import { KeyedChangeJournal } from '../../../shared/collections/keyed-change-journal'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import type {
  ReportedWorkspaceView,
  WindowWorkspaceView
} from '../../../shared/workspace-layout/workspace-layout-reported-view'

type ClientReport = { view: ReportedWorkspaceView; tier: 'live' | 'refresh'; order: number }

function outranks(a: ClientReport, b: ClientReport): boolean {
  return a.tier === b.tier ? a.order > b.order : a.tier === 'live'
}

export type WorkspaceViewReport = { view: WindowWorkspaceView; fromWindow: boolean }

export class WorkspaceViewReports {
  /** Workspace key → the window's latest view, for the window generation that sent it. */
  private fromWindow = new Map<string, WindowWorkspaceView>()
  private windowGeneration: string | null = null
  /** Paired desktop connection id → workspace key → its report. */
  private readonly fromClients = new Map<string, Map<string, ClientReport>>()
  private order = 0
  private readonly changes = new KeyedChangeJournal()

  get changeCursor(): number {
    return this.changes.cursor()
  }

  changedWorkspacesSince(cursor: number): ReadonlySet<string> | null {
    return this.changes.since(cursor)
  }

  /** The window's changed workspaces, each whole; a new window generation starts from none. */
  recordWindow(
    generation: string | null,
    views: Readonly<Record<string, WindowWorkspaceView>> | undefined
  ): { reset: boolean } {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return { reset: false }
    }
    const reset = generation !== this.windowGeneration
    if (reset) {
      this.windowGeneration = generation
      this.fromWindow = new Map()
    }
    const entries = Object.entries(views ?? {})
    for (const [workspace, view] of entries) {
      this.fromWindow.set(workspace, view)
    }
    if (reset) {
      this.changes.publish(null)
    } else if (entries.length > 0) {
      this.changes.publish(new Set(entries.map(([workspace]) => workspace)))
    }
    return { reset }
  }

  /** A paired desktop's report; true when it is the connection's first. A group-only report keeps
   *  the rest of that workspace's view. */
  reportFromClient(
    connectionId: string,
    activeGroupByWorkspace: Readonly<Record<string, string | null>>,
    viewByWorkspace: Readonly<Record<string, ReportedWorkspaceView>> | undefined,
    refresh = false
  ): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
    const known = this.fromClients.get(connectionId)
    const reports = known ?? new Map<string, ClientReport>()
    this.fromClients.set(connectionId, reports)
    const workspaces = new Set([
      ...Object.keys(activeGroupByWorkspace),
      ...Object.keys(viewByWorkspace ?? {})
    ])
    for (const workspace of workspaces) {
      const previous = reports.get(workspace)
      const whole = viewByWorkspace?.[workspace]
      const groupId = Object.hasOwn(activeGroupByWorkspace, workspace)
        ? activeGroupByWorkspace[workspace]
        : undefined
      const base = whole ?? previous?.view ?? { activeGroupId: null }
      const view = groupId !== undefined ? { ...base, activeGroupId: groupId } : base
      // A resubscribe on the same connection re-sends its view: it keeps the rank it earned.
      reports.set(
        workspace,
        refresh && previous?.tier === 'live'
          ? { ...previous, view }
          : { view, tier: refresh ? 'refresh' : 'live', order: ++this.order }
      )
    }
    if (workspaces.size > 0) {
      this.changes.publish(workspaces)
    }
    return known === undefined
  }

  /** The window generation whose reports are held; null before a window reported. */
  get reportingWindowGeneration(): string | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    return this.windowGeneration
  }

  /** Forgets a closed connection's reports; returns the workspaces it had reported. */
  dropClient(connectionId: string): string[] {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return []
    }
    const reported = [...(this.fromClients.get(connectionId)?.keys() ?? [])]
    this.fromClients.delete(connectionId)
    if (reported.length > 0) {
      this.changes.publish(new Set(reported))
    }
    return reported
  }

  /** The report the workspace's rows follow; null when no client reported it. */
  viewOf(workspace: string, windowAttached: boolean): WorkspaceViewReport | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    const windowView = windowAttached ? this.fromWindow.get(workspace) : undefined
    if (windowView) {
      return { view: windowView, fromWindow: true }
    }
    let best: ClientReport | undefined
    for (const reports of this.fromClients.values()) {
      const reported = reports.get(workspace)
      if (reported && (!best || outranks(reported, best))) {
        best = reported
      }
    }
    return best ? { view: best.view, fromWindow: false } : null
  }

  /** The reported group, else the saved view's (after a restart no one has reported yet). */
  groupFor(
    workspace: string,
    windowAttached: boolean,
    savedGroupId: () => string | null | undefined
  ): string | undefined {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return savedGroupId() ?? undefined
    }
    const reported = this.viewOf(workspace, windowAttached)
    const groupId = reported ? reported.view.activeGroupId : savedGroupId()
    return groupId ?? undefined
  }
}
