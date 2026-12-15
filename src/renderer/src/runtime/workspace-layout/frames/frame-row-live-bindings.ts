// A paired server's frames name each pane's live terminal, so its rows show that binding before a
// pane mounts, as the session.tabs mirror did: parking, retention and live-PTY reads all need it.
// A row's restore flags stay: a remote binding with every pane live already settles them.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { PublishedTerminal } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PublishedPaneBinding,
  WorkspaceLayoutRecordChange
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import { recordDraft, tabBucketDraft } from '@/store/record-transitions/keyed-record-transitions'
import type { LayoutFrameBuildHolds } from './workspace-layout-frame-builds'

type RowBindingState = Pick<AppState, 'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId'>

const sameIds = (a: readonly string[] | undefined, b: readonly string[]): boolean =>
  (a?.length ?? 0) === b.length && b.every((id, index) => a?.[index] === id)

type Owner = {
  id: string
  entityId: string
  rowIndex: number
  root: PublishedTerminal['root']
  count: number
  allHaveBindings: boolean
}
type Leaf = { owner: Owner; last?: { ptyId: string; generation: number } }
export type LocalWorkspace = {
  tabs: Map<string, Owner>
  leaves: Map<string, Leaf>
  dirty: Map<string, PublishedPaneBinding>
  deferred: Map<string, PublishedPaneBinding>
  rebuild: boolean
}
type Candidates = { rowIndex: number; ids: string[] }
export type LocalRetirements = ReadonlyMap<
  string,
  ReadonlyMap<string, { readonly rowIndex: number; readonly ids: readonly string[] }>
>

export function noteLocalRecord(
  ws: LocalWorkspace,
  change: Exclude<WorkspaceLayoutRecordChange, { change: 'removed' }>
): void {
  if (
    change.change === 'layout' ||
    change.tabs?.removed?.length ||
    change.tabs?.order ||
    change.tabs?.set?.some((tab) =>
      tab.terminal ? ws.tabs.get(tab.id)?.entityId !== tab.entityId : ws.tabs.has(tab.id)
    ) ||
    change.paneTrees?.removed?.length ||
    change.paneTrees?.set?.some((tree, _, trees) => {
      const owner = ws.tabs.get(tree.tabId)
      if (!owner || owner.count !== tree.panes.length) {
        return true
      }
      // A single tree cannot lose a bound leaf without removing its binding.
      const mayMove = trees.length > 1 || !owner.allHaveBindings || change.bindings?.removed?.length
      return mayMove && !sameJson(tree.root, owner.root)
    })
  ) {
    ws.rebuild = true
    return
  }
  for (const id of change.bindings?.removed ?? []) {
    const leaf = ws.leaves.get(id)
    if (leaf) {
      leaf.owner.allHaveBindings = false
    }
    ws.deferred.delete(id)
    ws.dirty.delete(id)
  }
  for (const binding of change.bindings?.set ?? []) {
    ws.deferred.delete(binding.leafId)
    const generation = ws.leaves.get(binding.leafId)?.last?.generation
    if (
      !binding.ptyId ||
      binding.status ||
      binding.ptyGeneration === undefined ||
      (generation !== undefined && binding.ptyGeneration <= generation)
    ) {
      ws.dirty.delete(binding.leafId)
    } else {
      ws.dirty.set(binding.leafId, binding)
    }
  }
}

export function createLocalPaneObservations(observed: Map<string, LocalWorkspace>) {
  function released(key: string): void {
    const ws = observed.get(key)
    if (ws?.deferred.size) {
      for (const [id, binding] of ws.deferred) {
        ws.dirty.set(id, binding)
      }
      ws.deferred.clear()
    }
  }
  function observe(
    cache: WorkspaceLayoutCache,
    keys: readonly string[],
    holds: Pick<LayoutFrameBuildHolds, 'keepsTerminalLayout' | 'held'>
  ): LocalRetirements | undefined {
    let retired: Map<string, Map<string, Candidates>> | undefined
    function update(key: string, ws: LocalWorkspace, leaf: Leaf, pane: PublishedPaneBinding): void {
      const { id, entityId, rowIndex } = leaf.owner
      const { ptyId, ptyGeneration } = pane
      const last = leaf.last
      if (
        !ptyId ||
        pane.status ||
        typeof ptyGeneration !== 'number' ||
        (last && ptyGeneration <= last.generation)
      ) {
        return
      }
      if (
        holds.keepsTerminalLayout(entityId) ||
        holds.held.isTabHeld(key, id) ||
        holds.held.isTabHeld(key, entityId)
      ) {
        ws.deferred.set(pane.leafId, pane)
        return
      }
      if (last && last.ptyId !== ptyId) {
        retired ??= new Map()
        const tabs = retired.get(key) ?? new Map<string, Candidates>()
        const candidate: Candidates = tabs.get(entityId) ?? { rowIndex, ids: [] }
        candidate.ids.push(last.ptyId)
        tabs.set(entityId, candidate)
        retired.set(key, tabs)
      }
      leaf.last = { ptyId, generation: ptyGeneration }
    }
    for (const key of keys) {
      const prev = observed.get(key)
      if (prev && !prev.rebuild) {
        for (const [id, binding] of prev.dirty) {
          const leaf = prev.leaves.get(id)
          if (leaf) {
            update(key, prev, leaf, binding)
          }
        }
        prev.dirty.clear()
        continue
      }
      const layout = cache[key]
      if (!layout) {
        observed.delete(key)
        continue
      }
      // Replacing the index drops closed identities even if their pane trees are held.
      const ws: LocalWorkspace = {
        tabs: new Map(),
        leaves: new Map(),
        dirty: new Map(),
        deferred: new Map(),
        rebuild: false
      }
      for (const { id, entityId, terminal } of layout.tabs) {
        if (!terminal) {
          continue
        }
        const owner = {
          id,
          entityId,
          rowIndex: ws.tabs.size,
          root: terminal.root,
          count: terminal.panes.length,
          allHaveBindings: true
        }
        ws.tabs.set(id, owner)
        for (const pane of terminal.panes) {
          owner.allHaveBindings &&= pane.ptyGeneration !== undefined || !!pane.ptyId
          const old = prev?.leaves.get(pane.leafId)
          const leaf = { owner, last: old?.owner.entityId === entityId ? old.last : undefined }
          ws.leaves.set(pane.leafId, leaf)
          update(key, ws, leaf, pane)
        }
      }
      observed.set(key, ws)
    }
    return retired
  }

  return {
    observe,
    released,
    pruneUndrawn(keys: Iterable<string>, drawn: (key: string) => boolean) {
      for (const key of keys) {
        if (!drawn(key)) {
          observed.delete(key)
        }
      }
    }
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
