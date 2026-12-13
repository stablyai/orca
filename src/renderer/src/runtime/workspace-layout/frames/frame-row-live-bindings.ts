// A paired server's frames name each pane's live terminal, so its rows show that binding before a
// pane mounts, as the session.tabs mirror did: parking, retention and live-PTY reads all need it.
// A row's restore flags stay: a remote binding with every pane live already settles them.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { recordDraft, tabBucketDraft } from '@/store/record-transitions/keyed-record-transitions'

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

/** Each tab's terminals the frames name as slept: the server stopped them, so none is live. */
function sleptPtyIdsByTabId(
  layout: WorkspaceLayoutCache[string],
  layouts: RowBindingState['terminalLayoutsByTabId']
): Map<string, Set<string>> {
  const slept = new Map<string, Set<string>>()
  for (const tab of layout.tabs) {
    for (const pane of tab.terminal?.panes ?? []) {
      if (pane.status !== 'sleeping') {
        continue
      }
      const ids = slept.get(tab.entityId) ?? new Set<string>()
      const boundPtyId = layouts[tab.entityId]?.ptyIdsByLeafId?.[pane.leafId]
      for (const ptyId of [pane.ptyId, boundPtyId]) {
        if (ptyId) {
          ids.add(ptyId)
        }
      }
      slept.set(tab.entityId, ids)
    }
  }
  return slept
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
        const sleptIds = slept.get(row.id)
        const current = state.ptyIdsByTabId[row.id]
        if (sleptIds && current?.some((id) => sleptIds.has(id))) {
          ptyIdsByTabId.set(
            row.id,
            current.filter((id) => !sleptIds.has(id))
          )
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
