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
    const prev = ws.dirty.get(binding.leafId) ?? ws.deferred.get(binding.leafId)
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
      const superseded = carryHistory(prev, binding) ?? prev?.superseded
      ws.dirty.set(binding.leafId, superseded ? { ...binding, superseded } : binding)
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
    holds: Pick<LayoutFrameBuildHolds, 'keepsTerminalLayout' | 'held'>,
    state: Pick<AppState, 'ptyIdsByTabId' | 'tabsByWorktree'>
  ): LocalRetirements | undefined {
    let retired: Map<string, Map<string, Candidates>> | undefined
    let rowCursor: { map: Map<string, TerminalTab>; next: number } | undefined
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
              const tabId = candidate.id
              cursor.map.set(tabId, candidate)
              if (tabId === entityId) {
                row = candidate
              }
            }
          }
          const rowPtyId = row?.ptyId
          if (last) {
            history.delete(last.ptyId)
          }
          if (history.size > 1) {
            const retained = new Set<string>()
            if (rowPtyId && history.has(rowPtyId)) {
              retained.add(rowPtyId)
            }
            for (const id of attached ?? []) {
              if (history.has(id)) {
                retained.add(id)
                if (retained.size === history.size) {
                  break
                }
              }
            }
            if (retained.size < history.size) {
              for (const id of history.keys()) {
                if (!retained.has(id)) {
                  history.delete(id)
                }
              }
            }
          } else {
            const id = history.keys().next().value
            if (id !== undefined && id !== rowPtyId && !attached?.includes(id)) {
              history.delete(id)
            }
          }
          if (!history.size) {
            pane.superseded = undefined
          }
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
          const survives = old?.owner.entityId === entityId
          const leaf = { owner, last: survives ? old.last : undefined }
          ws.leaves.set(pane.leafId, leaf)
          const staged = survives
            ? (prev?.dirty.get(pane.leafId) ?? prev?.deferred.get(pane.leafId))
            : undefined
          const superseded = carryHistory(staged, pane)
          update(key, ws, leaf, superseded ? { ...pane, superseded } : pane)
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
