// A paired server's frames name each pane's live terminal, so its rows show that binding before a
// pane mounts, as the session.tabs mirror did: parking, retention and live-PTY reads all need it.
// A row's restore flags stay: a remote binding with every pane live already settles them.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { markFullResync } from '@/store/record-transitions/keyed-record-transitions'

type RowBindingState = Pick<AppState, 'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId'>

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

/** The rows and binding lists of `keys` as the frames bind them; empty when they already are. */
export function frameRowLiveBindingsPatch(
  state: RowBindingState,
  cache: WorkspaceLayoutCache,
  keys: Iterable<string>,
  /** A tab the window's own split or close holds as drawn: its bindings stay the window's. */
  isHeld: (key: string, tabId: string) => boolean = () => false
): Partial<RowBindingState> {
  let tabsByWorktree: AppState['tabsByWorktree'] | null = null
  let ptyIdsByTabId: AppState['ptyIdsByTabId'] | null = null
  for (const key of keys) {
    const layout = cache[key]
    const rows = state.tabsByWorktree[key]
    if (!layout || !rows) {
      continue
    }
    const live = livePanesByTabId(layout)
    let nextRows: TerminalTab[] | null = null
    rows.forEach((row, index) => {
      const panes = live.get(row.id)
      if (!panes || isHeld(key, row.id)) {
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
        ptyIdsByTabId ??= { ...state.ptyIdsByTabId }
        ptyIdsByTabId[row.id] = ptyIds
      }
    })
    if (nextRows) {
      tabsByWorktree ??= { ...state.tabsByWorktree }
      tabsByWorktree[key] = nextRows
    }
  }
  return {
    // Cold path: bindings imported from a server's frames.
    ...(tabsByWorktree
      ? { tabsByWorktree: markFullResync(tabsByWorktree, 'host-mirror-frame') }
      : {}),
    ...(ptyIdsByTabId ? { ptyIdsByTabId: markFullResync(ptyIdsByTabId, 'host-mirror-frame') } : {})
  }
}
