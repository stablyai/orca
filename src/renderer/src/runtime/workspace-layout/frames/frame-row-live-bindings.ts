// A paired server's frames name each pane's live terminal, so its rows show that binding before a
// pane mounts, as the session.tabs mirror did: parking, retention and live-PTY reads all need it.
// A row's restore flags stay: a remote binding with every pane live already settles them.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { recordDraft, tabBucketDraft } from '@/store/record-transitions/keyed-record-transitions'

type RowBindingState = Pick<
  AppState,
  | 'tabsByWorktree'
  | 'ptyIdsByTabId'
  | 'terminalLayoutsByTabId'
  | 'activeWorktreeId'
  | 'groupsByWorktree'
  | 'unifiedTabsByWorktree'
>

const sameIds = (a: readonly string[] | undefined, b: readonly string[]): boolean =>
  (a?.length ?? 0) === b.length && b.every((id, index) => a?.[index] === id)

/** Each live pane's terminal, in tree order, by tab id; a pane with a start status has none yet. */
function livePanesByTabId(
  layout: WorkspaceLayoutCache[string]
): Map<string, { leafId: string; ptyId: string }[]> {
  const live = new Map<string, { leafId: string; ptyId: string }[]>()
  for (const tab of layout.tabs) {
    const panes = (tab.terminal?.panes ?? []).flatMap((pane) =>
      pane.ptyId && !pane.status ? [{ leafId: pane.leafId, ptyId: pane.ptyId }] : []
    )
    if (panes.length > 0) {
      live.set(tab.entityId, panes)
    }
  }
  return live
}

/** Per tab with a slept pane: the terminals it no longer runs, or `all` when every pane sleeps. */
function sleptPtyIdsByTabId(
  layout: WorkspaceLayoutCache[string],
  layouts: RowBindingState['terminalLayoutsByTabId']
): Map<string, Set<string> | 'all'> {
  const slept = new Map<string, Set<string> | 'all'>()
  for (const tab of layout.tabs) {
    const panes = tab.terminal?.panes ?? []
    const sleeping = panes.filter((pane) => pane.status === 'sleeping')
    if (sleeping.length === 0) {
      continue
    }
    // A pane's binding may already be gone from the frame and layout, so a fully slept tab drops all.
    if (sleeping.length === panes.length) {
      slept.set(tab.entityId, 'all')
      continue
    }
    const ids = new Set<string>()
    for (const pane of sleeping) {
      for (const ptyId of [pane.ptyId, layouts[tab.entityId]?.ptyIdsByLeafId?.[pane.leafId]]) {
        if (ptyId) {
          ids.add(ptyId)
        }
      }
    }
    slept.set(tab.entityId, ids)
  }
  return slept
}

/** As the terminal overlay decides: the active workspace's tab that is its group's active tab. */
function isTabShown(state: RowBindingState, key: string, tabId: string): boolean {
  if (state.activeWorktreeId !== key) {
    return false
  }
  const groups = state.groupsByWorktree[key] ?? []
  return (state.unifiedTabsByWorktree[key] ?? []).some(
    (tab) =>
      tab.entityId === tabId &&
      groups.some((group) => group.id === tab.groupId && group.activeTabId === tab.id)
  )
}

/** The rows and binding lists of `keys` as the frames bind them; empty when they already are. */
export function frameRowLiveBindingsPatch(
  state: RowBindingState,
  cache: WorkspaceLayoutCache,
  keys: Iterable<string>,
  /** A tab the window's own split or close holds as drawn: its bindings stay the window's. */
  isHeld: (key: string, tabId: string) => boolean = () => false
): Partial<RowBindingState> {
  const tabsByWorktree = tabBucketDraft(state.tabsByWorktree)
  const ptyIdsByTabId = recordDraft(state.ptyIdsByTabId)
  for (const key of keys) {
    const layout = cache[key]
    const rows = state.tabsByWorktree[key]
    if (!layout || !rows) {
      continue
    }
    const live = livePanesByTabId(layout)
    const slept = sleptPtyIdsByTabId(layout, state.terminalLayoutsByTabId)
    let nextRows: TerminalTab[] | null = null
    rows.forEach((row, index) => {
      if (isHeld(key, row.id)) {
        return
      }
      const panes = live.get(row.id)
      if (!panes) {
        // The layout's leaf bindings stay as the wake hint; only the live record drops a slept terminal.
        // A shown pane keeps it: losing its binding reconnects the pane, and a shown slept pane wakes on connect.
        const sleptIds = slept.get(row.id)
        const current = state.ptyIdsByTabId[row.id]
        if (!sleptIds || !current?.length || isTabShown(state, key, row.id)) {
          return
        }
        const next = sleptIds === 'all' ? [] : current.filter((id) => !sleptIds.has(id))
        if (next.length < current.length) {
          ptyIdsByTabId.set(row.id, next)
        }
        return
      }
      const activeLeafId = state.terminalLayoutsByTabId[row.id]?.activeLeafId
      const ptyId = (panes.find((pane) => pane.leafId === activeLeafId) ?? panes[0]!).ptyId
      if (row.ptyId !== ptyId) {
        nextRows ??= [...rows]
        nextRows[index] = { ...row, ptyId }
      }
      const ptyIds = panes.map((pane) => pane.ptyId)
      if (!sameIds(state.ptyIdsByTabId[row.id], ptyIds)) {
        ptyIdsByTabId.set(row.id, ptyIds)
      }
    })
    if (nextRows) {
      tabsByWorktree.set(key, nextRows)
    }
  }
  const rows = tabsByWorktree.finish()
  const ptyIds = ptyIdsByTabId.finish()
  return {
    ...(rows !== state.tabsByWorktree ? { tabsByWorktree: rows } : {}),
    ...(ptyIds !== state.ptyIdsByTabId ? { ptyIdsByTabId: ptyIds } : {})
  }
}
