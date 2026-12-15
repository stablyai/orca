// A paired server's frames name each pane's live terminal, so its rows show that binding before a
// pane mounts, as the session.tabs mirror did: parking, retention and live-PTY reads all need it.
// A row's restore flags stay: a remote binding with every pane live already settles them.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { recordDraft, tabBucketDraft } from '@/store/record-transitions/keyed-record-transitions'
import type { LayoutFrameBuildHolds } from './workspace-layout-frame-builds'

type RowBindingState = Pick<AppState, 'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId'>

const sameIds = (a: readonly string[] | undefined, b: readonly string[]): boolean =>
  (a?.length ?? 0) === b.length && b.every((id, index) => a?.[index] === id)

export type RetiredLocalPtyIdsByTabId = ReadonlyMap<string, ReadonlySet<string>>

type ObservedLocalPane = { ptyId: string; ptyGeneration: number }

export function createLocalPaneRetirementTracker() {
  const observed = new Map<string, Map<string, ObservedLocalPane>>()
  let streamEpoch: string | undefined
  const reset = (epoch?: string): void => {
    observed.clear()
    streamEpoch = epoch
  }
  return {
    clear: (): void => observed.clear(),
    reset: (): void => reset(),
    pruneUndrawn: (keys: Iterable<string>, drawn: (key: string) => boolean): void => {
      if (observed.size === 0) {
        return
      }
      for (const key of keys) {
        if (!drawn(key)) {
          observed.delete(key)
        }
      }
    },
    noteFrame: (frame: WorkspaceLayoutChangeFrame): void => {
      if (frame.type === 'snapshot') {
        reset(frame.epoch)
      } else if (frame.type === 'records') {
        if (frame.epoch !== streamEpoch) {
          reset(frame.epoch)
        }
        for (const change of frame.workspaces) {
          if (change.change === 'removed') {
            observed.delete(change.key)
          }
        }
      } else if (frame.type === 'removed') {
        observed.delete(frame.key)
      }
    },
    observe: (
      cache: WorkspaceLayoutCache,
      keys: readonly string[],
      holds: Pick<LayoutFrameBuildHolds, 'keepsTerminalLayout' | 'held'>
    ): RetiredLocalPtyIdsByTabId | undefined => {
      let retired: Map<string, Set<string>> | undefined
      for (const key of keys) {
        const layout = cache[key]
        if (!layout) {
          observed.delete(key)
          continue
        }
        const prevPanes = observed.get(key)
        let panes = prevPanes
        const seen = prevPanes ? new Set<string>() : null
        const heldTabs = prevPanes ? new Set<string>() : null
        for (const tab of layout.tabs) {
          if (!tab.terminal) {
            continue
          }
          const tabId = tab.entityId
          if (
            holds.keepsTerminalLayout(tabId) ||
            holds.held.isTabHeld(key, tab.id) ||
            holds.held.isTabHeld(key, tabId)
          ) {
            heldTabs?.add(tabId)
            continue
          }
          for (const pane of tab.terminal.panes) {
            const paneKey = `${tabId}\0${pane.leafId}`
            seen?.add(paneKey)
            if (!pane.ptyId || pane.status || typeof pane.ptyGeneration !== 'number') {
              continue
            }
            const prev = panes?.get(paneKey)
            if (!prev) {
              if (!panes) {
                panes = new Map()
                observed.set(key, panes)
              }
              panes.set(paneKey, { ptyId: pane.ptyId, ptyGeneration: pane.ptyGeneration })
            } else if (pane.ptyGeneration > prev.ptyGeneration) {
              if (pane.ptyId !== prev.ptyId) {
                retired ??= new Map()
                const ids = retired.get(tabId) ?? new Set<string>()
                ids.add(prev.ptyId)
                retired.set(tabId, ids)
              }
              panes!.set(paneKey, { ptyId: pane.ptyId, ptyGeneration: pane.ptyGeneration })
            }
          }
        }
        if (prevPanes) {
          for (const paneKey of prevPanes.keys()) {
            const tabId = paneKey.slice(0, paneKey.indexOf('\0'))
            if (
              !seen!.has(paneKey) &&
              !heldTabs!.has(tabId) &&
              !holds.keepsTerminalLayout(tabId) &&
              !holds.held.isTabHeld(key, tabId)
            ) {
              prevPanes.delete(paneKey)
            }
          }
          if (prevPanes.size === 0) {
            observed.delete(key)
          }
        }
      }
      return retired
    }
  }
}

/** Remove locally replaced terminals absent from the tab's current pane bindings; never insert from frames. */
export function frameRetiredLocalRowBindingsPatch(
  state: RowBindingState,
  keys: Iterable<string>,
  retiredByTabId: RetiredLocalPtyIdsByTabId,
  isHeld: (key: string, tabId: string) => boolean = () => false
): Partial<RowBindingState> {
  if (retiredByTabId.size === 0) {
    return {}
  }
  const tabsByWorktree = tabBucketDraft(state.tabsByWorktree)
  const ptyIdsByTabId = recordDraft(state.ptyIdsByTabId)
  for (const key of keys) {
    const rows = state.tabsByWorktree[key]
    if (!rows) {
      continue
    }
    let nextRows: TerminalTab[] | null = null
    rows.forEach((row, index) => {
      if (isHeld(key, row.id)) {
        return
      }
      const candidates = retiredByTabId.get(row.id)
      if (!candidates?.size) {
        return
      }
      const bound = state.terminalLayoutsByTabId[row.id]?.ptyIdsByLeafId
      const stillBound = bound ? new Set(Object.values(bound)) : null
      const isRetired = (id: string): boolean => candidates.has(id) && !stillBound?.has(id)
      const current = state.ptyIdsByTabId[row.id]
      const remaining = current?.some(isRetired) ? current.filter((id) => !isRetired(id)) : current
      if (remaining && remaining !== current) {
        ptyIdsByTabId.set(row.id, remaining)
      }
      if (row.ptyId && isRetired(row.ptyId)) {
        nextRows ??= [...rows]
        nextRows[index] = { ...row, ptyId: remaining?.at(-1) ?? null }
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
  layouts: RowBindingState['terminalLayoutsByTabId'],
  previousLayouts?: RowBindingState['terminalLayoutsByTabId']
): Map<string, Set<string> | 'all'> {
  const slept = new Map<string, Set<string> | 'all'>()
  for (const tab of layout.tabs) {
    const panes = tab.terminal?.panes ?? []
    const sleeping = panes.filter((pane) => pane.status === 'sleeping')
    if (sleeping.length === 0) {
      continue
    }
    if (sleeping.length === panes.length) {
      slept.set(tab.entityId, 'all')
      continue
    }
    const ids = new Set<string>()
    for (const pane of sleeping) {
      for (const ptyId of [
        pane.ptyId,
        layouts[tab.entityId]?.ptyIdsByLeafId?.[pane.leafId],
        previousLayouts?.[tab.entityId]?.ptyIdsByLeafId?.[pane.leafId]
      ]) {
        if (ptyId) {
          ids.add(ptyId)
        }
      }
    }
    slept.set(tab.entityId, ids)
  }
  return slept
}

/** The rows and binding lists of `keys` as the frames bind them; empty when they already are. */
export function frameRowLiveBindingsPatch(
  state: RowBindingState,
  cache: WorkspaceLayoutCache,
  keys: Iterable<string>,
  /** A tab the window's own split or close holds as drawn: its bindings stay the window's. */
  isHeld: (key: string, tabId: string) => boolean = () => false,
  /** Pre-frame leaf bindings, since a frame's layout build clears bindings on slept panes. */
  previousTerminalLayoutsByTabId?: RowBindingState['terminalLayoutsByTabId']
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
    let slept: Map<string, Set<string> | 'all'> | null = null
    let nextRows: TerminalTab[] | null = null
    rows.forEach((row, index) => {
      if (isHeld(key, row.id)) {
        return
      }
      const panes = live.get(row.id)
      if (!panes) {
        const current = state.ptyIdsByTabId[row.id]
        if (!current?.length) {
          return
        }
        slept ??= sleptPtyIdsByTabId(
          layout,
          state.terminalLayoutsByTabId,
          previousTerminalLayoutsByTabId
        )
        const sleptIds = slept.get(row.id)
        if (!sleptIds) {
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
