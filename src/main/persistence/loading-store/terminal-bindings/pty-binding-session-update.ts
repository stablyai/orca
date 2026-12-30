import { isTerminalLeafId } from '#shared/workspace-layout/stable-pane-id'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { cloneLayoutNode } from '../../restoring-sessions/terminal-layout-normalization'
import { layoutContainsLeafId } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { createMinimalPersistedTerminalTab } from '../../restoring-sessions/session-owner-fields'
import { placedSplitRoot } from '../../terminal-topology/pane-admission/terminal-pane-placement-graft'
import { tabRowPtyIdAfterLeafBinding } from './terminal-tab-pty-ownership'
import type { PersistPtyBindingArgs } from './pty-binding-persistence'
import { reusedTerminalIdUnbinding } from './reused-terminal-id-unbind'
import { noteSlicedSessionPatch } from '#shared/workspace-layout/persistence/workspace-layout-session-refs-cache'

type TabRows = WorkspaceSessionState['tabsByWorktree']

/** `session` is the caller's own copy: containers are replaced, never edited. `stamps` may already lack a reused ID's old panes. */
function updatePaneIncarnation(
  session: WorkspaceSessionState,
  args: PersistPtyBindingArgs,
  paneKey: string,
  stamps: WorkspaceSessionState['terminalPtyIncarnationsByPaneKey']
): void {
  if (args.incarnationId) {
    session.terminalPtyIncarnationsByPaneKey = { ...stamps, [paneKey]: args.incarnationId }
    if (session.terminalSurfaceTombstonesByPaneKey?.[paneKey]) {
      const { [paneKey]: _revived, ...tombstones } = session.terminalSurfaceTombstonesByPaneKey
      session.terminalSurfaceTombstonesByPaneKey = tombstones
    }
  } else if (args.dropsIncarnation && stamps?.[paneKey]) {
    const { [paneKey]: _dropped, ...remaining } = stamps
    session.terminalPtyIncarnationsByPaneKey = remaining
  }
}

/** The tab's row with its new process; `tab` itself when nothing changes. */
function rebindTab(
  tab: TerminalTab,
  layout: TerminalLayoutSnapshot | undefined,
  args: PersistPtyBindingArgs
): TerminalTab {
  const ptyId = tabRowPtyIdAfterLeafBinding(tab, layout?.ptyIdsByLeafId, args.leafId, args.ptyId)
  const startupCwd = args.correctStartupCwd
  const cwdChanged = startupCwd !== undefined && startupCwd !== tab.startupCwd
  if (ptyId === tab.ptyId && !cwdChanged) {
    return tab
  }
  return { ...tab, ...(startupCwd !== undefined ? { startupCwd } : {}), ptyId }
}

function bindTabRow(
  rows: TabRows,
  worktreeId: string,
  tab: TerminalTab | undefined,
  layout: TerminalLayoutSnapshot | undefined,
  args: PersistPtyBindingArgs
): TabRows {
  const tabs = rows?.[worktreeId] ?? []
  if (!tab) {
    // Persist spawn-created tabs before delayed renderer saves to keep their bindings from becoming orphans.
    const created = createMinimalPersistedTerminalTab({
      ...args,
      worktreeId,
      existingTabCount: tabs.length
    })
    return { ...rows, [worktreeId]: [...tabs, created] }
  }
  // Unchanged containers must stay identical: incremental saves compare entries by identity.
  const bound = rebindTab(tab, layout, args)
  return bound === tab
    ? rows
    : { ...rows, [worktreeId]: tabs.map((row) => (row === tab ? bound : row)) }
}

function fillMissingSelection(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabId: string
): void {
  session.activeWorktreeId ??= worktreeId
  session.activeTabId ??= tabId
  session.activeTabIdByWorktree = {
    ...session.activeTabIdByWorktree,
    [worktreeId]: session.activeTabIdByWorktree?.[worktreeId] ?? tabId
  }
}

function markWorkspaceStarted(session: WorkspaceSessionState, worktreeId: string): void {
  // Host-initiated binds must set the write-once default-terminal guard too.
  if (session.defaultTerminalTabsAppliedByWorktreeId?.[worktreeId] !== true) {
    session.defaultTerminalTabsAppliedByWorktreeId = {
      ...session.defaultTerminalTabsAppliedByWorktreeId,
      [worktreeId]: true
    }
  }
  // Acknowledged spawns must survive a crash before the renderer records their activity.
  const activeIds = session.activeWorktreeIdsOnShutdown
  if (activeIds && !activeIds.includes(worktreeId)) {
    session.activeWorktreeIdsOnShutdown = [...activeIds, worktreeId]
  }
}

/** Persists the pane before renderer saves, so a crash cannot strand its binding. */
function bindLayoutLeaf(
  layout: TerminalLayoutSnapshot | undefined,
  { leafId, ptyId, placement }: PersistPtyBindingArgs
): TerminalLayoutSnapshot {
  const ptyIdsByLeafId = { ...layout?.ptyIdsByLeafId, [leafId]: ptyId }
  if (!layout?.root) {
    return {
      ...layout,
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ptyIdsByLeafId
    }
  }
  if (layoutContainsLeafId(layout.root, leafId)) {
    return { ...layout, ptyIdsByLeafId }
  }
  // With main-owned layout, preserve the split position supplied by the window.
  const root = placedSplitRoot(layout.root, leafId, placement) || {
    type: 'split',
    direction: 'vertical',
    first: cloneLayoutNode(layout.root),
    second: { type: 'leaf', leafId }
  }
  const expandedIsGone = layout.expandedLeafId && !layoutContainsLeafId(root, layout.expandedLeafId)
  return {
    ...layout,
    root,
    activeLeafId: leafId,
    ...(expandedIsGone ? { expandedLeafId: null } : {}),
    ptyIdsByLeafId
  }
}

/** Host membership/incarnation changes must outrank stale renderer snapshots. */
function advanceTopologyFence(
  session: WorkspaceSessionState,
  args: PersistPtyBindingArgs,
  worktreeId: string,
  membershipChanged: boolean
): void {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const revision = session.terminalTopologyRevisionByRepoId?.[repoId] ?? 0
  const incarnationReconciled =
    args.expectedBinding !== undefined && args.incarnationId !== args.expectedBinding.incarnationId
  // A split establishes authority immediately, even before the first topology revision.
  const hasMembershipAuthority = revision > 0 || args.expectedSourceBinding !== undefined
  if (incarnationReconciled || (membershipChanged && hasMembershipAuthority)) {
    session.terminalTopologyRevisionByRepoId = {
      ...session.terminalTopologyRevisionByRepoId,
      [repoId]: revision + 1
    }
  }
}

/** Copy-on-write: returns a new session, never editing `previous` or its containers, and the workspaces it changed. */
export function applyPtyBinding(
  args: PersistPtyBindingArgs,
  previous: WorkspaceSessionState,
  bindingWorktreeId: string,
  paneKey: string
): { session: WorkspaceSessionState; workspaces: ReadonlySet<string> } {
  const { tabId, leafId, incarnationId } = args
  const session = { ...previous }
  // Unbind reused local IDs in the same commit that publishes the new incarnation.
  const unbound = incarnationId
    ? reusedTerminalIdUnbinding(session, { ...args, incarnationId })
    : null
  const {
    terminalPtyIncarnationsByPaneKey: stamps,
    tabsByWorktree: rows,
    terminalLayoutsByTabId: layouts
  } = unbound ?? session

  const tab = rows?.[bindingWorktreeId]?.find((row) => row.id === tabId)
  const layout = layouts?.[tabId]
  // Durable pane maps use UUID leaf keys; exclude legacy renderer-local IDs.
  const leafKeyed = isTerminalLeafId(leafId)
  const createsPane = leafKeyed && !layoutContainsLeafId(layout?.root ?? null, leafId)

  updatePaneIncarnation(session, args, paneKey, stamps)
  if (!tab) {
    fillMissingSelection(session, bindingWorktreeId, tabId)
  }
  session.tabsByWorktree = bindTabRow(rows, bindingWorktreeId, tab, layout, args)
  markWorkspaceStarted(session, bindingWorktreeId)
  session.terminalLayoutsByTabId = leafKeyed
    ? { ...layouts, [tabId]: bindLayoutLeaf(layout, args) }
    : layouts
  advanceTopologyFence(session, args, bindingWorktreeId, !tab || createsPane)

  const workspaces = new Set([bindingWorktreeId, ...(unbound?.workspaces ?? [])])
  noteSlicedSessionPatch(previous, session, [...workspaces])
  return { session, workspaces }
}
