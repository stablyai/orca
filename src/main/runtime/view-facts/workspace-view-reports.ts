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

type WindowViewEntry = {
  windowId: number
  view: WindowWorkspaceView
  order: number
}

type WindowReportState = {
  generation: string | null
  views: Map<string, WindowViewEntry>
}

function outranks(a: ClientReport, b: ClientReport): boolean {
  return a.tier === b.tier ? a.order > b.order : a.tier === 'live'
}

export type WorkspaceViewReport = { view: WindowWorkspaceView; fromWindow: boolean }

const DEFAULT_CLIENT_VIEW_ID = 'default'

export class WorkspaceViewReports {
  /** Window id → that window's latest reported workspace views for its current generation. */
  private readonly byWindow = new Map<number, WindowReportState>()
  /** Workspace key → highest-order live window view (O(1) lookup, never scanning N windows). */
  private readonly latestByWorkspace = new Map<string, WindowViewEntry>()
  /** Only populated when >1 live window concurrently reports the same workspace. */
  private readonly overflowByWorkspace = new Map<string, Map<number, WindowViewEntry>>()
  /** Paired desktop connection id → view id (windowKey, or 'default' for older callers) → workspace key → report. */
  private readonly fromClients = new Map<string, Map<string, Map<string, ClientReport>>>()
  private order = 0
  private readonly changes = new KeyedChangeJournal(ORCA_LAYOUT_OWNER_IS_MAIN ? 64 : 16)

  get changeCursor(): number {
    return this.changes.cursor()
  }

  changedWorkspacesSince(cursor: number): ReadonlySet<string> | null {
    return this.changes.since(cursor)
  }

  /** One window's changed workspaces, each whole; a new generation resets only that window's views. */
  recordWindow(
    windowId: number,
    generation: string | null,
    views: Readonly<Record<string, WindowWorkspaceView>> | undefined
  ): { reset: boolean; changedWorkspaces: string[] } {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return { reset: false, changedWorkspaces: [] }
    }
    let state = this.byWindow.get(windowId)
    const changed = new Set<string>()
    let reset = false
    if (!state) {
      reset = true
      state = { generation, views: new Map() }
      this.byWindow.set(windowId, state)
    } else if (generation !== state.generation) {
      reset = true
      for (const workspace of state.views.keys()) {
        changed.add(workspace)
        this.removeWindowWorkspace(workspace, windowId)
      }
      state.generation = generation
      state.views = new Map()
    }
    for (const [workspace, view] of Object.entries(views ?? {})) {
      const entry: WindowViewEntry = { windowId, view, order: ++this.order }
      state.views.set(workspace, entry)
      this.upsertWindowWorkspace(workspace, entry)
      changed.add(workspace)
    }
    if (changed.size > 0) {
      this.changes.publish(changed)
    }
    return { reset, changedWorkspaces: [...changed] }
  }

  /** Forgets a closed or failed window's reports; returns the workspaces whose view may have changed. */
  dropWindow(windowId: number): string[] {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return []
    }
    const state = this.byWindow.get(windowId)
    if (!state) {
      return []
    }
    this.byWindow.delete(windowId)
    const affected: string[] = []
    for (const workspace of state.views.keys()) {
      this.removeWindowWorkspace(workspace, windowId)
      affected.push(workspace)
    }
    if (affected.length > 0) {
      this.changes.publish(new Set(affected))
    }
    return affected
  }

  /** Clears every desktop window's reports (when transitioning to headless / windowless). */
  clearWindows(): string[] {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return []
    }
    const affected = [...this.latestByWorkspace.keys()]
    this.byWindow.clear()
    this.latestByWorkspace.clear()
    this.overflowByWorkspace.clear()
    if (affected.length > 0) {
      this.changes.publish(new Set(affected))
    }
    return affected
  }

  /** A paired desktop's report; true when it is the connection's first. A group-only report keeps
   *  the rest of that workspace's view. */
  reportFromClient(
    connectionId: string,
    activeGroupByWorkspace: Readonly<Record<string, string | null>>,
    viewByWorkspace: Readonly<Record<string, ReportedWorkspaceView>> | undefined,
    refresh = false,
    viewId = DEFAULT_CLIENT_VIEW_ID
  ): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
    const existingByView = this.fromClients.get(connectionId)
    const byView = existingByView ?? new Map<string, Map<string, ClientReport>>()
    if (!existingByView) {
      this.fromClients.set(connectionId, byView)
    }
    const reports = byView.get(viewId) ?? new Map<string, ClientReport>()
    byView.set(viewId, reports)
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
    return existingByView === undefined
  }

  /** The generation held for a specific window, or null before that window reported. */
  generationOf(windowId: number | null): string | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    return windowId !== null ? (this.byWindow.get(windowId)?.generation ?? null) : null
  }

  /** The window id currently supplying a desktop view for `workspace`, or null. */
  windowIdFor(workspace: string): number | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    return this.latestByWorkspace.get(workspace)?.windowId ?? null
  }

  /** Forgets one window view's reports on a shared connection; returns the workspaces it had reported. */
  dropClientView(connectionId: string, viewId = DEFAULT_CLIENT_VIEW_ID): string[] {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return []
    }
    const byView = this.fromClients.get(connectionId)
    const reports = byView?.get(viewId)
    if (!byView || !reports) {
      return []
    }
    const reported = [...reports.keys()]
    byView.delete(viewId)
    if (byView.size === 0) {
      this.fromClients.delete(connectionId)
    }
    if (reported.length > 0) {
      this.changes.publish(new Set(reported))
    }
    return reported
  }

  /** Forgets all views of a closed connection; returns the workspaces it had reported. */
  dropClient(connectionId: string): string[] {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return []
    }
    const byView = this.fromClients.get(connectionId)
    if (!byView) {
      return []
    }
    const reported = new Set<string>()
    for (const reports of byView.values()) {
      for (const workspace of reports.keys()) {
        reported.add(workspace)
      }
    }
    this.fromClients.delete(connectionId)
    if (reported.size > 0) {
      this.changes.publish(reported)
    }
    return [...reported]
  }

  /** The report the workspace's rows follow; null when no client reported it. */
  viewOf(
    workspace: string,
    windowAttached: boolean,
    ownerWindowId?: number | null
  ): WorkspaceViewReport | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    if (windowAttached) {
      if (ownerWindowId != null) {
        const owned = this.byWindow.get(ownerWindowId)?.views.get(workspace)
        if (owned) {
          return { view: owned.view, fromWindow: true }
        }
      }
      const latest = this.latestByWorkspace.get(workspace)
      if (latest) {
        return { view: latest.view, fromWindow: true }
      }
    }
    let best: ClientReport | undefined
    for (const byView of this.fromClients.values()) {
      for (const reports of byView.values()) {
        const reported = reports.get(workspace)
        if (reported && (!best || outranks(reported, best))) {
          best = reported
        }
      }
    }
    return best ? { view: best.view, fromWindow: false } : null
  }

  /** The reported group, else the saved view's (after a restart no one has reported yet). */
  groupFor(
    workspace: string,
    windowAttached: boolean,
    savedGroupId: () => string | null | undefined,
    ownerWindowId?: number | null
  ): string | undefined {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return savedGroupId() ?? undefined
    }
    const reported = this.viewOf(workspace, windowAttached, ownerWindowId)
    const groupId = reported ? reported.view.activeGroupId : savedGroupId()
    return groupId ?? undefined
  }

  private upsertWindowWorkspace(workspace: string, entry: WindowViewEntry): void {
    const current = this.latestByWorkspace.get(workspace)
    if (!current || current.windowId === entry.windowId) {
      this.latestByWorkspace.set(workspace, entry)
      return
    }
    let overflow = this.overflowByWorkspace.get(workspace)
    if (!overflow) {
      overflow = new Map()
      this.overflowByWorkspace.set(workspace, overflow)
    }
    overflow.delete(entry.windowId)
    overflow.set(current.windowId, current)
    this.latestByWorkspace.set(workspace, entry)
  }

  private removeWindowWorkspace(workspace: string, windowId: number): void {
    const current = this.latestByWorkspace.get(workspace)
    if (!current) {
      return
    }
    const overflow = this.overflowByWorkspace.get(workspace)
    if (current.windowId !== windowId) {
      overflow?.delete(windowId)
      if (overflow && overflow.size === 0) {
        this.overflowByWorkspace.delete(workspace)
      }
      return
    }
    let best: WindowViewEntry | undefined
    for (const candidate of overflow?.values() ?? []) {
      if (!best || candidate.order > best.order) {
        best = candidate
      }
    }
    if (!best) {
      this.latestByWorkspace.delete(workspace)
      this.overflowByWorkspace.delete(workspace)
      return
    }
    overflow?.delete(best.windowId)
    if (overflow && overflow.size === 0) {
      this.overflowByWorkspace.delete(workspace)
    }
    this.latestByWorkspace.set(workspace, best)
  }
}
