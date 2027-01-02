import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { sameJson } from '#shared/workspace-layout/persistence/workspace-layout-load-report'
import type { PublishedTerminal } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PublishedPaneBinding,
  WorkspaceLayoutRecordChange
} from '#shared/workspace-layout/published-layout/workspace-layout-records'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { LayoutFrameBuildHolds } from './workspace-layout-frame-builds'

type Owner = {
  id: string
  entityId: string
  rowIndex: number
  root: PublishedTerminal['root']
  count: number
  allHaveBindings: boolean
}
type Staged = PublishedPaneBinding & { superseded?: Map<string, number> }
type Leaf = { owner: Owner; gap?: Staged; last?: { ptyId: string; generation: number } }
export type LocalWorkspace = {
  tabs: Map<string, Owner>
  leaves: Map<string, Leaf>
  dirty: Map<string, Staged>
  deferred: Map<string, Staged>
  releasePending: boolean
  rebuild: boolean
}
type Candidates = { rowIndex: number; ids: string[] }
export type LocalRetirements = ReadonlyMap<
  string,
  ReadonlyMap<string, { readonly rowIndex: number; readonly ids: readonly string[] }>
>

function carryHistory(previous: Staged | undefined, current: PublishedPaneBinding) {
  const from = previous?.ptyGeneration
  const to = current.ptyGeneration ?? Infinity
  let history = previous?.superseded
  if (from !== undefined && from < to && previous?.ptyId && previous.ptyId !== current.ptyId) {
    history ??= new Map()
    history.set(previous.ptyId, from)
  }
  return history
}

// Merge confirmed history only at flush so discarded deltas cannot mutate it.
function withDeferred(previous: Staged | undefined, pane: Staged): Staged {
  const history = carryHistory(previous, pane)
  if (!history) {
    return pane
  }
  pane.superseded?.forEach((generation, id) => history.set(id, generation))
  if (pane.ptyId && history.has(pane.ptyId)) {
    history.delete(pane.ptyId)
  }
  return { ...pane, superseded: history }
}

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
  function invalidate(leafId: string) {
    const staged = ws.dirty.get(leafId)
    if (staged || ws.deferred.has(leafId)) {
      ws.dirty.set(leafId, { leafId, superseded: carryHistory(staged, { leafId }) })
    }
  }
  for (const id of change.bindings?.removed ?? []) {
    const leaf = ws.leaves.get(id)
    if (leaf) {
      leaf.owner.allHaveBindings = false
    }
    invalidate(id)
  }
  for (const binding of change.bindings?.set ?? []) {
    const { leafId, ptyId, ptyGeneration: gen, status } = binding
    const last = ws.leaves.get(leafId)?.last
    if (!ptyId || status || gen === undefined || (last && gen <= last.generation)) {
      invalidate(leafId)
    } else {
      const superseded = carryHistory(ws.dirty.get(leafId), binding)
      ws.dirty.set(leafId, superseded ? { ...binding, superseded } : binding)
    }
  }
}

type LiveBinding = Staged & { ptyId: string; ptyGeneration: number }

/** A running terminal newer than the one last confirmed for the leaf. */
function isNewLiveBinding(binding: Staged, last: Leaf['last']): binding is LiveBinding {
  const { ptyId, status, ptyGeneration } = binding
  return (
    !!ptyId &&
    !status &&
    typeof ptyGeneration === 'number' &&
    (!last || ptyGeneration > last.generation)
  )
}

/** Finds which replaced terminals the store still uses. It remembers how far it read each list, so a
 *  flush reads each row and attachment at most once. */
function createReplacedPtySearch(state: Pick<AppState, 'ptyIdsByTabId' | 'tabsByWorktree'>) {
  let rowsRead: { key: string; byId: Map<string, TerminalTab>; next: number } | undefined
  let attachmentsRead: Map<string, { ids: Set<string>; next: number }> | undefined

  function rowOf(key: string, { entityId, rowIndex }: Owner): TerminalTab | undefined {
    const rows = state.tabsByWorktree[key]
    const expected = rows?.[rowIndex]
    if (!rows || expected?.id === entityId) {
      return expected
    }
    if (rowsRead?.key !== key) {
      rowsRead = { key, byId: new Map(), next: 0 }
    }
    let row = rowsRead.byId.get(entityId)
    while (!row && rowsRead.next < rows.length) {
      const candidate = rows[rowsRead.next++]!
      rowsRead.byId.set(candidate.id, candidate)
      row = rowsRead.byId.get(entityId)
    }
    return row
  }

  /** The part of `history` older than `limit` that the tab's row or attachments still name. */
  return function stillUsed(
    key: string,
    { owner, last }: Leaf,
    history: Map<string, number>,
    limit: number
  ): Map<string, number> | undefined {
    const used = new Map<string, number>()
    const mostPossible = history.size - (last && history.has(last.ptyId) ? 1 : 0)
    const keepIfReplaced = (id: string): void => {
      const generation = history.get(id)
      if (id !== last?.ptyId && generation !== undefined && generation < limit) {
        used.set(id, generation)
      }
    }
    const attached = state.ptyIdsByTabId[owner.entityId]
    const rowPtyId = rowOf(key, owner)?.ptyId
    if (rowPtyId) {
      keepIfReplaced(rowPtyId)
    }
    if (used.size < mostPossible && attached?.length) {
      attachmentsRead ??= new Map()
      let read = attachmentsRead.get(owner.entityId)
      if (!read) {
        read = { ids: new Set(), next: 0 }
        attachmentsRead.set(owner.entityId, read)
      } else if (read.ids.size < history.size) {
        read.ids.forEach(keepIfReplaced)
      } else {
        for (const id of history.keys()) {
          if (read.ids.has(id)) {
            keepIfReplaced(id)
          }
        }
      }
      while (used.size < mostPossible && read.next < attached.length) {
        const id = attached[read.next++]!
        read.ids.add(id)
        keepIfReplaced(id)
      }
    }
    if (used.size === 0) {
      return undefined
    }
    return used.size === history.size ? history : used
  }
}

/** The terminals a confirmed binding replaces: the one confirmed before it, then older ones staged since. */
function replacedPtyIds(
  { last }: Leaf,
  pane: Staged,
  { ptyId, ptyGeneration }: LiveBinding
): string[] {
  const ids = last && last.ptyId !== ptyId ? [last.ptyId] : []
  pane.superseded?.forEach((generation, id) => {
    if (generation < ptyGeneration && id !== ptyId) {
      ids.push(id)
    }
  })
  return ids
}

export function createLocalPaneObservations(observed: Map<string, LocalWorkspace>) {
  function released(key: string): void {
    const ws = observed.get(key)
    if (ws?.deferred.size && !ws.releasePending) {
      ws.releasePending = true
    }
  }
  function observe(
    cache: WorkspaceLayoutCache,
    keys: readonly string[],
    holds: Pick<LayoutFrameBuildHolds, 'keepsTerminalLayout' | 'held'>,
    state: Pick<AppState, 'ptyIdsByTabId' | 'tabsByWorktree'>
  ): LocalRetirements | undefined {
    let retired: Map<string, Map<string, Candidates>> | undefined
    let stillUsed: ReturnType<typeof createReplacedPtySearch> | undefined

    const isHeld = (key: string, { id, entityId }: Owner): boolean =>
      holds.keepsTerminalLayout(entityId) ||
      holds.held.isTabHeld(key, id) ||
      holds.held.isTabHeld(key, entityId)

    function retire(key: string, { entityId, rowIndex }: Owner, ids: readonly string[]): void {
      if (ids.length === 0) {
        return
      }
      retired ??= new Map()
      const tabs = retired.get(key) ?? new Map<string, Candidates>()
      const candidate: Candidates = tabs.get(entityId) ?? { rowIndex, ids: [] }
      candidate.ids.push(...ids)
      tabs.set(entityId, candidate)
      retired.set(key, tabs)
    }

    /** Confirms a leaf's new terminal and retires the ones it replaced. While the tab is held, or the leaf
     *  has no new terminal, it only keeps the replaced ones still in use for a later flush. */
    function update(key: string, ws: LocalWorkspace, leaf: Leaf, binding: Staged, prev?: Staged) {
      const { leafId, superseded } = binding
      const live = isNewLiveBinding(binding, leaf.last) ? binding : undefined
      if (!live && !prev && !leaf.gap && !superseded) {
        return
      }
      const pane = withDeferred(prev ?? leaf.gap, live ?? { leafId, superseded })
      if (live && !isHeld(key, leaf.owner)) {
        retire(key, leaf.owner, replacedPtyIds(leaf, pane, live))
        leaf.gap = undefined
        leaf.last = { ptyId: live.ptyId, generation: live.ptyGeneration }
        return
      }
      if (pane.superseded) {
        stillUsed ??= createReplacedPtySearch(state)
        pane.superseded = stillUsed(key, leaf, pane.superseded, live?.ptyGeneration ?? Infinity)
      }
      if (live) {
        ws.deferred.set(leafId, pane)
      }
      leaf.gap = !live && pane.superseded ? pane : undefined
    }

    for (const key of keys) {
      const prev = observed.get(key)
      if (prev && !prev.rebuild) {
        if (prev.releasePending) {
          prev.releasePending = false
          for (const [id, binding] of prev.deferred) {
            prev.dirty.set(id, prev.dirty.get(id) ?? { ...binding, superseded: undefined })
          }
        }
        for (const [id, binding] of prev.dirty) {
          const leaf = prev.leaves.get(id)
          if (leaf) {
            const deferred = prev.deferred.get(id)
            prev.deferred.delete(id)
            update(key, prev, leaf, binding, deferred)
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
        releasePending: false,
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
          const survives = old?.owner.entityId === entityId
          const leaf = { owner, last: survives ? old.last : undefined }
          ws.leaves.set(pane.leafId, leaf)
          const dirty = survives && prev?.dirty.get(pane.leafId)
          const superseded = dirty ? carryHistory(dirty, pane) : undefined
          const staged = superseded ? { ...pane, superseded } : pane
          const deferred = survives ? (prev?.deferred.get(pane.leafId) ?? old.gap) : undefined
          update(key, ws, leaf, staged, deferred)
        }
      }
      observed.set(key, ws)
    }
    return retired
  }

  return {
    clearDrawn: () => observed.clear(),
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
