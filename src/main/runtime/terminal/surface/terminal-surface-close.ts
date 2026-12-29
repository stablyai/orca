import type { RuntimeSessionTabCloseReason } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  hasClosedTerminalTabRecord,
  recordClosedTerminalTabTombstone
} from '../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import type { TerminalLayoutSnapshot } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalSurfaceCloseTarget } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import {
  closeTerminalTabInWorkspaceSession,
  type WorkspaceSessionTerminalTabCloseResult
} from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import { retireTerminalSurfaceFromPersistence } from './mobile-session-terminal-persistence-retirement'
import { collectTerminalLayoutPaneLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { advanceTerminalTopologyRevision } from '../../../persistence/terminal-topology/pane-ownership/terminal-topology-membership'
import type { DurableProfileStateMutation } from '../../../persistence/loading-store/store-runtime-state'
import {
  refusePersistedSetupAutoClose,
  type PersistedSetupAutoCloseGuard
} from '../../session-lifecycle/close/mobile-session-setup-close-guard'
import {
  capturePersistedTerminalTabCopy,
  isSamePersistedTerminalTabCopy,
  type PersistedTerminalTabCopy
} from './workspace-session-terminal-tab-retirement-identity'

/** Where a pane close lands: its own removal, its tab's last pane, or a pane the copy lacks. */
export type PaneCloseResolution = 'pane' | 'last-pane' | 'absent'

/** Only positive evidence that this is the last pane widens a close to its tab; empty copies prove nothing. */
export function resolvePaneClose(
  leafIds: readonly string[] | null,
  leafId: string
): PaneCloseResolution {
  if (!leafIds?.includes(leafId)) {
    return 'absent'
  }
  return leafIds.length === 1 ? 'last-pane' : 'pane'
}

/** Every copy of a tab's panes main can read when it resolves a close it started. */
export type TerminalCloseLayoutCopies = {
  /** The desktop renderer lists the tab, so it owns the tab's panes. */
  rendererListsTab: boolean
  /** The tab's rows in the published session snapshot. */
  snapshotRows: readonly { leafId: string; parentLayout?: TerminalLayoutSnapshot }[]
  /** The tab's panes in the renderer-published runtime graph. */
  graphLeafIds: readonly string[]
  sessionLayout: TerminalLayoutSnapshot | undefined
}

/** Reads the panes from whoever owns the tab's layout; `null` means no copy records any. */
function readLayoutOwnerLeafIds(copies: TerminalCloseLayoutCopies): readonly string[] | null {
  const published =
    copies.snapshotRows
      .map((row) => collectTerminalLayoutPaneLeafIds(row.parentLayout))
      .find((leafIds) => leafIds.length > 0) ?? []
  const rows = copies.snapshotRows.map((row) => row.leafId)
  // Why: main's saved layout lacks a renderer split whose PTY binding has not committed yet;
  // the published layout outranks the graph, which relay recovery can leave with stale panes.
  const ownerCopies = copies.rendererListsTab
    ? [published, copies.graphLeafIds, rows]
    : [collectTerminalLayoutPaneLeafIds(copies.sessionLayout), published, rows]
  // Why: a layout saved before its pane mounted (or a graph before its panes register) is empty.
  return ownerCopies.find((leafIds) => leafIds.length > 0) ?? null
}

/** Only last-pane widens to tab close, including renderer pin guard; main-layout builds resolve against saved main layout alone. */
export function resolveTerminalCloseTarget(
  target: TerminalSurfaceCloseTarget,
  copies: TerminalCloseLayoutCopies
): PaneCloseResolution | 'tab' {
  return target.kind === 'tab'
    ? 'tab'
    : resolvePaneClose(readLayoutOwnerLeafIds(copies), target.leafId)
}

export type TerminalSurfaceCloseResult = WorkspaceSessionTerminalTabCloseResult & {
  resolution: PaneCloseResolution | 'tab'
}

/** Commit tab/pane removal and advance topology revision so stale saves cannot restore it. Pane closes never remove siblings; tab closes stamp the owning host partition. */
export function closeTerminalSurfaceInWorkspaceSession(
  session: WorkspaceSessionState,
  worktreeId: string,
  target: TerminalSurfaceCloseTarget,
  options: {
    force?: boolean
    equalize?: boolean
    paneIncarnationId?: string
    reason: RuntimeSessionTabCloseReason
    now?: number
  }
): TerminalSurfaceCloseResult {
  if (target.kind === 'pane') {
    const layout = session.terminalLayoutsByTabId[target.tabId]
    const resolution = resolvePaneClose(
      layout ? collectTerminalLayoutPaneLeafIds(layout) : null,
      target.leafId
    )
    // Why: the exit may already have retired this pane, leaving only live siblings to lose.
    if (!layout || resolution !== 'pane') {
      return { session, ptyIdsToKill: [], closed: false, pinned: false, resolution }
    }
    // The pane's own binding is passed so the retirement's stale-binding fence always admits it;
    // the incarnation seen when the close was asked refuses a pane restarted since.
    const retired = retireTerminalSurfaceFromPersistence(
      session,
      {
        worktreeId,
        parentTabId: target.tabId,
        leafId: target.leafId,
        ptyId: layout.ptyIdsByLeafId?.[target.leafId] ?? '',
        ...(options.paneIncarnationId ? { incarnationId: options.paneIncarnationId } : {})
      },
      options.equalize
    )
    return {
      session: retired,
      ptyIdsToKill: [],
      closed: retired !== session,
      pinned: false,
      resolution
    }
  }
  const result = closeTerminalTabInWorkspaceSession(session, worktreeId, target.tabId, {
    force: options.force
  })
  if (result.pinned) {
    return { ...result, resolution: 'tab' }
  }
  // Why a tab this session never listed is still recorded: its spawn may commit later and graft it.
  const recorded: WorkspaceSessionState = {
    ...result.session,
    closedTerminalTabTombstonesByTabId: recordClosedTerminalTabTombstone(
      result.session.closedTerminalTabTombstonesByTabId,
      target.tabId,
      { worktreeId, reason: options.reason },
      options.now ?? Date.now()
    )
  }
  return {
    ...result,
    session: result.closed ? advanceTerminalTopologyRevision(recorded, worktreeId) : recorded,
    resolution: 'tab'
  }
}

/** How one close commits; `reason` is recorded only when the close resolves to the whole tab. */
export type TerminalSurfaceCloseOptions = {
  equalize?: boolean
  allowMissing?: boolean
  force?: boolean
  reason?: RuntimeSessionTabCloseReason
  /** The desktop renderer's own close: its layout owner already removed the tab. Goes away
   *  once main owns the terminal layout. */
  closedByLayoutOwner?: boolean
  /** Re-verified inside the durable mutation before committing a Setup auto-close. */
  autoCloseSetup?: PersistedSetupAutoCloseGuard
}

/** The desktop renderer's close intent as its IPC delivers it; main alone passes 'pty-exit'. */
export type RendererTerminalClose = {
  worktreeId: string
  target: TerminalSurfaceCloseTarget
  reason?: 'user' | 'cleanup'
}

/** What one close's durable mutation reads and writes, resolved when the writer admits it. */
export type TerminalSurfaceCloseCommit = {
  worktreeId: string
  target: TerminalSurfaceCloseTarget
  options: TerminalSurfaceCloseOptions
  /** The session as it was when the close was asked, before the writer admitted it. */
  requestedSession: WorkspaceSessionState | null | undefined
  /** The tab's owner identity still matches the one the close was asked against. */
  ownerMatches: () => boolean
  /** The partitions holding the tab, routed partition first; empty when unroutable. */
  hostIds: () => readonly WorkspaceSessionPartitionId[]
  /** Fence every holder against new/rebound copies, not just ownerMatches' first holder; capture snapshots because binding writes mutate sessions in place. */
  requestedHolders?: ReadonlyMap<WorkspaceSessionPartitionId, PersistedTerminalTabCopy>
  getSession: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState | null | undefined
  setSession: (session: WorkspaceSessionState, hostId: WorkspaceSessionPartitionId) => void
  onClosed: (ptyIdsToKill: string[]) => void
}

/** The first holder's session when the close is asked, plus every holder's copy when fenced. */
export function captureTerminalCloseRequest(
  worktreeId: string,
  target: TerminalSurfaceCloseTarget,
  hostIds: readonly WorkspaceSessionPartitionId[],
  store: {
    getWorkspaceSession: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState | undefined
  },
  fenced: boolean
): Pick<TerminalSurfaceCloseCommit, 'requestedSession' | 'requestedHolders'> {
  const requestedSession = hostIds[0] ? store.getWorkspaceSession(hostIds[0]) : null
  if (!fenced) {
    return { requestedSession }
  }
  const copyOf = (id: WorkspaceSessionPartitionId) =>
    capturePersistedTerminalTabCopy(store.getWorkspaceSession(id), worktreeId, target.tabId)
  return { requestedSession, requestedHolders: new Map(hostIds.map((id) => [id, copyOf(id)])) }
}

/** Builds the close's durable mutation: a refusal persists nothing and is its value. */
export function terminalSurfaceCloseMutation(
  commit: TerminalSurfaceCloseCommit
): () => DurableProfileStateMutation<Error | undefined> {
  const { target } = commit
  // Why: a pane is fenced by its own binding, so a sibling split during the write cannot refuse it.
  const paneIncarnationId =
    target.kind === 'pane'
      ? commit.requestedSession?.terminalPtyIncarnationsByPaneKey?.[
          `${target.tabId}:${target.leafId}`
        ]
      : undefined
  return () => {
    if (!commit.ownerMatches()) {
      return { value: new Error('terminal_pane_owner_changed'), persist: false }
    }
    const results: {
      hostId: WorkspaceSessionPartitionId
      session: WorkspaceSessionState
      result: TerminalSurfaceCloseResult
    }[] = []
    for (const hostId of commit.hostIds()) {
      const session = commit.getSession(hostId)
      if (!session) {
        return { value: new Error('workspace_session_unavailable'), persist: false }
      }
      const result = closeTerminalSurfaceInWorkspaceSession(session, commit.worktreeId, target, {
        force: commit.options.force,
        equalize: commit.options.equalize,
        paneIncarnationId,
        reason: commit.options.reason ?? 'user'
      })
      if (result.pinned) {
        return { value: new Error('terminal_tab_pinned'), persist: false }
      }
      results.push({ hostId, session, result })
    }
    const { requestedHolders } = commit
    const changedCopy =
      requestedHolders !== undefined &&
      results
        .slice(1)
        .some(
          ({ hostId, session }) =>
            !requestedHolders.has(hostId) ||
            !isSamePersistedTerminalTabCopy(
              requestedHolders.get(hostId) ?? null,
              capturePersistedTerminalTabCopy(session, commit.worktreeId, target.tabId)
            )
        )
    if (changedCopy) {
      return { value: new Error('terminal_pane_owner_changed'), persist: false }
    }
    if (commit.options.autoCloseSetup && target.kind === 'tab') {
      const setupRefusal = refusePersistedSetupAutoClose(
        commit.options.autoCloseSetup,
        results.map(({ session, result }) => ({ before: session, after: result.session })),
        commit.worktreeId,
        target.tabId
      )
      if (setupRefusal) {
        return { value: setupRefusal, persist: false }
      }
    }
    const closed = results.filter(({ result }) => result.closed)
    if (closed.length === 0) {
      const routed = results[0]
      if (!routed) {
        // An unroutable workspace (its folder record is gone) has nothing to close.
        return { value: undefined, persist: false }
      }
      const recorded = routed.session.closedTerminalTabTombstonesByTabId
      // Stamp missing tabs in the routed partition to reject late spawns; repeated close echoes need no second write,
      // unless this close is the first one asked for after an exit.
      if (
        commit.options.allowMissing &&
        target.kind === 'tab' &&
        (!hasClosedTerminalTabRecord(recorded, target.tabId) ||
          (recorded?.[target.tabId]?.reason === 'pty-exit' && commit.options.reason !== 'pty-exit'))
      ) {
        commit.setSession(routed.result.session, routed.hostId)
        return { value: undefined }
      }
      return {
        value: commit.options.allowMissing ? undefined : new Error('tab_not_found'),
        persist: false
      }
    }
    // Why every holder: a legacy relay reattach can leave one tab in two partitions.
    for (const { hostId, result } of closed) {
      commit.setSession(result.session, hostId)
    }
    commit.onClosed([...new Set(closed.flatMap(({ result }) => result.ptyIdsToKill))])
    // Bookkeeping cannot undo user close or skip kill; failed persistence leaves the in-memory removal dirty for the next write.
    return { value: undefined }
  }
}
