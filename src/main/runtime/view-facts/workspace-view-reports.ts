import { revokeAgentSessionPublicationFences } from '../agent-session/agent-session-publication-fence'
// What each client last reported it shows of the workspaces main owns (in memory only). Precedence per
// workspace: the host window's report; another client's only when the host has no window or the window
// has not reported that workspace. Among those, a live report outranks a reconnect refresh, then the later wins.

import { KeyedChangeJournal } from '../../../shared/collections/keyed-change-journal'
import { structuralValuesEqual } from '../../../shared/collections/structural-value-equality'
import type {
  ReportedEditorFile,
  ReportedWorkspaceView,
  WindowWorkspaceView
} from '../../../shared/workspace-layout/workspace-layout-reported-view'
import { ClientViewReports, DEFAULT_CLIENT_VIEW_ID } from './client-view-reports'

type WindowViewEntry = {
  windowId: number
  view: WindowWorkspaceView
  order: number
}

type WindowReportState = {
  generation: string | null
  views: Map<string, WindowViewEntry>
}

export type WorkspaceViewReport = { view: WindowWorkspaceView; fromWindow: boolean }

export class WorkspaceViewReports {
  /** Window id → that window's latest reported workspace views for its current generation. */
  private readonly byWindow = new Map<number, WindowReportState>()
  /** Workspace key → highest-order live window view (O(1) lookup, never scanning N windows). */
  private readonly latestByWorkspace = new Map<string, WindowViewEntry>()
  /** Only populated when >1 live window concurrently reports the same workspace. */
  private readonly overflowByWorkspace = new Map<string, Map<number, WindowViewEntry>>()
  /** Paired desktop connection id → view id (windowKey, or 'default' for older callers) → workspace key → report. */
  private readonly fromClients = new ClientViewReports()
  private order = 0
  private readonly changes = new KeyedChangeJournal(64)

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
    let state = this.byWindow.get(windowId)
    const changed = new Set<string>()
    const prevEffective = new Map<string, WindowWorkspaceView | undefined>()
    let reset = false
    if (!state) {
      reset = true
      state = { generation, views: new Map() }
      this.byWindow.set(windowId, state)
    } else if (generation !== state.generation) {
      revokeAgentSessionPublicationFences(['thread-desktop'])
      reset = true
      for (const workspace of state.views.keys()) {
        prevEffective.set(workspace, this.latestByWorkspace.get(workspace)?.view)
        this.removeWindowWorkspace(workspace, windowId)
        changed.add(workspace)
      }
      state.generation = generation
      state.views = new Map()
    }
    if (views) {
      for (const workspace in views) {
        if (!Object.hasOwn(views, workspace)) {
          continue
        }
        const view = views[workspace]!
        const prev = prevEffective.has(workspace)
          ? prevEffective.get(workspace)
          : this.latestByWorkspace.get(workspace)?.view
        // Reuse the previous view reference when another window reports an identical view so rows are not rebuilt.
        const unchanged = prev !== undefined && structuralValuesEqual(prev, view)
        const entry: WindowViewEntry = {
          windowId,
          view: unchanged ? prev : view,
          order: ++this.order
        }
        state.views.set(workspace, entry)
        if (this.windowIdFor(workspace) !== windowId) {
          revokeAgentSessionPublicationFences([`thread-layout:${workspace}`])
        }
        this.upsertWindowWorkspace(workspace, entry)
        if (unchanged) {
          changed.delete(workspace)
        } else {
          changed.add(workspace)
        }
      }
    }
    if (changed.size > 0) {
      this.changes.publish(changed)
    }
    return { reset, changedWorkspaces: [...changed] }
  }

  /** Forgets a closed or failed window's reports; returns the workspaces whose view may have changed. */
  dropWindow(windowId: number): string[] {
    revokeAgentSessionPublicationFences(['thread-desktop'])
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
    revokeAgentSessionPublicationFences(['thread-desktop'])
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
    viewId = DEFAULT_CLIENT_VIEW_ID,
    liveViewIds?: readonly string[]
  ): boolean {
    const { isFirst, changed } = this.fromClients.report(
      connectionId,
      activeGroupByWorkspace,
      viewByWorkspace,
      refresh,
      viewId,
      liveViewIds,
      () => ++this.order
    )
    if (changed.size > 0) {
      this.changes.publish(changed)
    }
    return isFirst
  }

  /** The generation held for a specific window, or null before that window reported. */
  generationOf(windowId: number | null): string | null {
    return windowId !== null ? (this.byWindow.get(windowId)?.generation ?? null) : null
  }

  /** The window id currently supplying a desktop view for `workspace`, or null. */
  windowIdFor(workspace: string): number | null {
    return this.latestByWorkspace.get(workspace)?.windowId ?? null
  }

  /** Reported editor dirty/untitled states for one specific window's view of `workspace`. */
  editorFilesForWindow(
    workspace: string,
    windowId: number | null
  ): Readonly<Record<string, ReportedEditorFile>> | undefined {
    return windowId !== null
      ? this.byWindow.get(windowId)?.views.get(workspace)?.view.editorFiles
      : undefined
  }

  /** Forgets one window view's reports on a shared connection; returns the workspaces it had reported. */
  dropClientView(connectionId: string, viewId = DEFAULT_CLIENT_VIEW_ID): string[] {
    const reported = this.fromClients.dropView(connectionId, viewId)
    if (reported.length > 0) {
      this.changes.publish(new Set(reported))
    }
    return reported
  }

  /** Forgets all views of a closed connection; returns the workspaces it had reported. */
  dropClient(connectionId: string): string[] {
    const reported = this.fromClients.dropConnection(connectionId)
    if (reported.length > 0) {
      this.changes.publish(new Set(reported))
    }
    return reported
  }

  clientViewCount(connectionId: string): number {
    return this.fromClients.viewCountFor(connectionId)
  }

  /** The report the workspace's rows follow; null when no client reported it. */
  viewOf(
    workspace: string,
    windowAttached: boolean,
    ownerWindowId?: number | null
  ): WorkspaceViewReport | null {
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
    const best = this.fromClients.bestFor(workspace)
    return best ? { view: best.view, fromWindow: false } : null
  }

  /** The reported group, else the saved view's (after a restart no one has reported yet). */
  groupFor(
    workspace: string,
    windowAttached: boolean,
    savedGroupId: () => string | null | undefined,
    ownerWindowId?: number | null
  ): string | undefined {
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
