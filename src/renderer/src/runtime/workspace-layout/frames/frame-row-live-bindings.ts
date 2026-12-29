// A paired server's frames name each pane's live terminal, so its rows show that binding before a
// pane mounts, as the session.tabs mirror did: parking, retention and live-PTY reads all need it.
// A row's restore flags stay: a remote binding with every pane live already settles them.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  recordDraft,
  tabBucketDraft,
  type RecordDraft
} from '@/store/record-transitions/keyed-record-transitions'
import type { LocalRetirements } from './frame-local-pane-observations'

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
  return rowBindingsPatch(
    rows !== state.tabsByWorktree ? rows : undefined,
    ptyIds !== state.ptyIdsByTabId ? ptyIds : undefined
  )
}

function removeObsoletePtyIds(
  current: string[] | undefined,
  obsolete: (id: string) => boolean,
  index: number,
  firstId: string | undefined
): string[] | undefined {
  if (!current) {
    return current
  }
  let remaining: string[] | undefined
  if (firstId !== undefined) {
    if (obsolete(firstId)) {
      remaining = current.slice(0, index)
    }
    index++
  }
  for (; index < current.length; index++) {
    const id = current[index]!
    if (obsolete(id)) {
      remaining ??= current.slice(0, index)
    } else {
      remaining?.push(id)
    }
  }
  return remaining ?? current
}

/** Only main's proven predecessors can leave the local list. A sibling may still own one. */
export function frameRetiredLocalRowBindingsPatch(
  state: RowBindingState,
  retired: LocalRetirements,
  include: (key: string) => boolean = () => true
): Partial<RowBindingState> {
  let tabs: RecordDraft<TerminalTab[]> | undefined
  let lists: RecordDraft<string[]> | undefined
  for (const [key, candidates] of retired) {
    const rows = include(key) ? state.tabsByWorktree[key] : undefined
    if (!rows) {
      continue
    }
    let nextRows: TerminalTab[] | undefined
    let indexByTabId: Map<string, number> | undefined
    for (const [tabId, { rowIndex, ids }] of candidates) {
      const hint = rows[rowIndex]
      const hintedRow = hint?.id === tabId ? hint : undefined
      const singleId = ids.length === 1 ? ids[0] : undefined
      const unbound = singleId === undefined ? new Set(ids) : undefined
      const rowId = hintedRow?.ptyId
      const rowMatchesCandidate = rowId && (unbound ? unbound.has(rowId) : rowId === singleId)
      let current: string[] | undefined
      let firstIndex = 0
      let firstId: string | undefined
      if (hintedRow && !rowMatchesCandidate) {
        current = state.ptyIdsByTabId[tabId]
        if (current) {
          for (; firstIndex < current.length; firstIndex++) {
            const id = current[firstIndex]!
            if (unbound ? unbound.has(id) : id === singleId) {
              firstId = id
              break
            }
          }
        }
        if (firstId === undefined) {
          continue
        }
      }

      const bindings = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId
      let singleBound = false
      for (const leafId in bindings) {
        if (!Object.hasOwn(bindings, leafId)) {
          continue
        }
        const id = bindings[leafId]
        if (id === singleId && singleId !== undefined) {
          singleBound = true
          break
        }
        if (id !== undefined && unbound?.delete(id) && unbound.size === 0) {
          break
        }
      }
      if (singleBound || unbound?.size === 0) {
        continue
      }
      // Optimistic placement can differ from main's terminal order.
      let index = rowIndex
      let row = hintedRow
      if (!row) {
        if (!indexByTabId) {
          indexByTabId = new Map()
          for (const [position, { id }] of rows.entries()) {
            if (!indexByTabId.has(id)) {
              indexByTabId.set(id, position)
            }
          }
        }
        const displacedIndex = indexByTabId.get(tabId)
        if (displacedIndex === undefined) {
          continue
        }
        index = displacedIndex
        row = rows[index]
      }
      if (!row) {
        continue
      }
      current ??= state.ptyIdsByTabId[tabId]
      const obsolete = (id: string) => (unbound ? unbound.has(id) : id === singleId)
      const remaining = removeObsoletePtyIds(current, obsolete, firstIndex, firstId)
      if (remaining && remaining !== current) {
        lists ??= recordDraft(state.ptyIdsByTabId)
        lists.set(tabId, remaining)
      }
      if (row.ptyId && obsolete(row.ptyId)) {
        nextRows ??= rows.slice()
        nextRows[index] = { ...row, ptyId: remaining?.at(-1) ?? null }
      }
    }
    if (nextRows) {
      tabs ??= tabBucketDraft(state.tabsByWorktree)
      tabs.set(key, nextRows)
    }
  }
  return rowBindingsPatch(tabs?.finish(), lists?.finish())
}

function rowBindingsPatch(
  rows: RowBindingState['tabsByWorktree'] | undefined,
  lists: RowBindingState['ptyIdsByTabId'] | undefined
): Partial<RowBindingState> {
  return {
    ...(rows ? { tabsByWorktree: rows } : {}),
    ...(lists ? { ptyIdsByTabId: lists } : {})
  }
}
