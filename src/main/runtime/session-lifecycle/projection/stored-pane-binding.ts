import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { collectPersistedTerminalLeafIds } from '../../terminal/surface/mobile-session-layout-projection'
import type { RestoredPane } from '../../terminal/recovery/restored-pane-start'

/** The pane's stored terminal; undefined while unbound, null once the layout no longer holds it. */
export function storedPaneBindingIn(
  session: WorkspaceSessionState | null | undefined,
  { worktreeId, tabId, leafId }: RestoredPane
): string | null | undefined {
  const row = session?.tabsByWorktree?.[worktreeId]?.find((candidate) => candidate.id === tabId)
  return bindingForRow(session, tabId, leafId, row)
}

type Row = WorkspaceSessionState['tabsByWorktree'][string][number]

function bindingForRow(
  session: WorkspaceSessionState | null | undefined,
  tabId: string,
  leafId: string,
  row: Row | undefined
) {
  if (!row) {
    return null
  }
  const layout = session?.terminalLayoutsByTabId?.[tabId]
  // A pane closed out of a split is gone though its sibling keeps the tab.
  if (layout?.root && !collectPersistedTerminalLeafIds(layout).includes(leafId)) {
    return null
  }
  // Why: a tab saved with no layout is one pane, the one the projection lists for it.
  return layout ? layout.ptyIdsByLeafId?.[leafId] : (row.ptyId ?? undefined)
}

/** Every stored leaf id, plus the ids of tabs saved with no layout, whose one pane names no leaf. */
export function storedLeafAndBareTabIds(
  sessions: Iterable<WorkspaceSessionState | null | undefined>
): Set<string> {
  const ids = new Set<string>()
  for (const session of sessions) {
    const layouts = session?.terminalLayoutsByTabId ?? {}
    for (const layout of Object.values(layouts)) {
      for (const leafId of collectPersistedTerminalLeafIds(layout)) {
        ids.add(leafId)
      }
    }
    for (const row of Object.values(session?.tabsByWorktree ?? {}).flat()) {
      if (!layouts[row.id]) {
        ids.add(row.id)
      }
    }
  }
  return ids
}

/** Resolves the tab's holding partition first (matching layout apply), falling back to the workspace session. */
export function storedPaneBindingForTab(
  pane: RestoredPane,
  hostIdsForTab: (worktreeId: string, tabId: string) => readonly string[],
  sessionForHost: (hostId: string) => WorkspaceSessionState | null | undefined,
  sessionForWorktree: (worktreeId: string) => WorkspaceSessionState | null | undefined
): string | null | undefined {
  const hostId = hostIdsForTab(pane.worktreeId, pane.tabId)[0]
  const session = (hostId ? sessionForHost(hostId) : null) ?? sessionForWorktree(pane.worktreeId)
  return storedPaneBindingIn(session, pane)
}

/** The pane keeps a sleep or resume record: it resumes from that, whatever its last terminal did. */
export function storedPaneResumeRecordIn(
  session: WorkspaceSessionState | null | undefined,
  { tabId, leafId }: RestoredPane
): boolean {
  return session?.sleepingAgentSessionsByPaneKey?.[`${tabId}:${leafId}`] !== undefined
}

// Workspace edits replace the tab arrays. Keep the index only as long as its snapshot.
const rows = new WeakMap<Row[], Map<string, Row>>()
const unified = new WeakMap<object, Set<string>>()

export function indexedPaneBinding(
  { worktreeId, tabId, leafId }: RestoredPane,
  routed: WorkspaceSessionState | null | undefined,
  store?: {
    getWorkspaceSessionHostIds?: () => readonly string[]
    getWorkspaceSession?: (id: string) => WorkspaceSessionState | null | undefined
  } | null
) {
  function lookup(session: WorkspaceSessionState | null | undefined) {
    const tabs = session?.tabsByWorktree[worktreeId]
    if (tabs) {
      let index = rows.get(tabs)
      if (!index) {
        index = new Map(tabs.map((row) => [row.id, row]))
        rows.set(tabs, index)
      }
      const row = index.get(tabId)
      if (row) {
        return { binding: bindingForRow(session, tabId, leafId, row) }
      }
    }
    const other = session?.unifiedTabs?.[worktreeId]
    if (other) {
      let ids = unified.get(other)
      if (!ids) {
        ids = new Set(
          other.flatMap((tab) => (tab.contentType === 'terminal' ? [tab.entityId, tab.id] : []))
        )
        unified.set(other, ids)
      }
      if (ids.has(tabId)) {
        return { binding: null }
      }
    }
    return null
  }
  const first = lookup(routed)
  if (first) {
    return first.binding
  }
  for (const id of store?.getWorkspaceSessionHostIds?.() ?? []) {
    const match = lookup(store?.getWorkspaceSession?.(id))
    if (match) {
      return match.binding
    }
  }
  return null
}
