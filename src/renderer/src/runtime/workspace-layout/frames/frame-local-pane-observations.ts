import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { PublishedTerminal } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  PublishedPaneBinding,
  WorkspaceLayoutRecordChange
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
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
type Leaf = { owner: Owner; last?: { ptyId: string; generation: number } }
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
  const to = current.ptyGeneration
  if (from === undefined || to === undefined || from > to) {
    return undefined
  }
  let history = previous?.superseded
  if (previous?.ptyId && current.ptyId && previous.ptyId !== current.ptyId && from < to) {
    history ??= new Map()
    history.set(previous.ptyId, from)
  }
  return history
}

// Merge confirmed history only at flush so discarded deltas cannot mutate it.
function withDeferred(previous: Staged | undefined, pane: Staged): Staged {
  const history = carryHistory(previous, pane) ?? previous?.superseded
  if (!history || !pane.ptyId) {
    return pane
  }
  pane.superseded?.forEach((generation, id) => history.set(id, generation))
  if (history.has(pane.ptyId)) {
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
  for (const id of change.bindings?.removed ?? []) {
    const leaf = ws.leaves.get(id)
    if (leaf) {
      leaf.owner.allHaveBindings = false
    }
    ws.deferred.delete(id)
    ws.dirty.delete(id)
  }
  for (const binding of change.bindings?.set ?? []) {
    const prev = ws.dirty.get(binding.leafId)
    const generation = ws.leaves.get(binding.leafId)?.last?.generation
    if (
      !binding.ptyId ||
      binding.status ||
      binding.ptyGeneration === undefined ||
      (generation !== undefined && binding.ptyGeneration <= generation)
    ) {
      ws.dirty.delete(binding.leafId)
      if (ws.deferred.has(binding.leafId)) {
        ws.dirty.set(binding.leafId, { leafId: binding.leafId })
      }
    } else {
      const superseded = carryHistory(prev, binding) ?? prev?.superseded
      ws.dirty.set(binding.leafId, superseded ? { ...binding, superseded } : binding)
    }
  }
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
    let rowCursor: { map: Map<string, TerminalTab>; next: number } | undefined
    let attachments: Map<string, { set: Set<string>; next: number }> | undefined
    function update(key: string, ws: LocalWorkspace, leaf: Leaf, pane: Staged): void {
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
        const history = pane.superseded
        if (history) {
          const attached = state.ptyIdsByTabId[entityId]
          const rows = state.tabsByWorktree[key]
          let row = rows?.[rowIndex]
          if (rows && row?.id !== entityId) {
            const cursor = (rowCursor ??= { map: new Map(), next: 0 })
            row = cursor.map.get(entityId)
            while (!row && cursor.next < rows.length) {
              const candidate = rows[cursor.next++]!
              cursor.map.set(candidate.id, candidate)
              row = cursor.map.get(entityId)
            }
          }
          const eligible = history.size - (last && history.has(last.ptyId) ? 1 : 0)
          const next = new Map<string, number>()
          const retain = (id: string) => {
            const gen = next.has(id) ? undefined : history.get(id)
            if (id !== last?.ptyId && gen !== undefined && gen < ptyGeneration) {
              next.set(id, gen)
            }
          }
          if (row?.ptyId) {
            retain(row.ptyId)
          }
          if (next.size < eligible && attached?.length) {
            let cursor = (attachments ??= new Map()).get(entityId)
            if (!cursor) {
              cursor = { set: new Set(), next: 0 }
              attachments.set(entityId, cursor)
            } else {
              const scanPrefix = cursor.set.size < history.size
              for (const id of scanPrefix ? cursor.set : history.keys()) {
                if (scanPrefix || cursor.set.has(id)) {
                  retain(id)
                }
              }
            }
            while (next.size < eligible && cursor.next < attached.length) {
              const id = attached[cursor.next++]!
              cursor.set.add(id)
              retain(id)
            }
          }
          pane.superseded =
            next.size === 0 ? undefined : next.size === history.size ? history : next
        }
        ws.deferred.set(pane.leafId, pane)
        return
      }
      function nominate(oldId: string): void {
        if (oldId === ptyId) {
          return
        }
        retired ??= new Map()
        const tabs = retired.get(key) ?? new Map<string, Candidates>()
        const candidate: Candidates = tabs.get(entityId) ?? { rowIndex, ids: [] }
        candidate.ids.push(oldId)
        tabs.set(entityId, candidate)
        retired.set(key, tabs)
      }
      if (last) {
        nominate(last.ptyId)
      }
      if (pane.superseded) {
        for (const [old, generation] of pane.superseded) {
          if (generation < ptyGeneration) {
            nominate(old)
          }
        }
      }
      leaf.last = { ptyId, generation: ptyGeneration }
    }
    for (const key of keys) {
      rowCursor = undefined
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
            const pane = withDeferred(prev.deferred.get(id), binding)
            prev.deferred.delete(id)
            update(key, prev, leaf, pane)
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
          const deferred = survives ? prev?.deferred.get(pane.leafId) : undefined
          update(key, ws, leaf, withDeferred(deferred, staged))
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
