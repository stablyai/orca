import { isDeepStrictEqual } from 'node:util'
import type { TerminalPaneLayoutNode } from '#shared/workspace-layout/terminal-tab-types'
import { removeLayoutLeaf } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'

export type SplitRollback = {
  before?: TerminalPaneLayoutNode
  admitted?: TerminalPaneLayoutNode
  pending?: Set<SplitRollback>
}

const pendingByStore = new WeakMap<object, Map<string, Set<SplitRollback>>>()

/** Keep only starts still in flight in this tab, in admission order. */
export function trackSplitRatios(
  store: object,
  hostId: string | undefined,
  tab: { workspace: string; tabId: string },
  rollback: SplitRollback
): () => void {
  const tabs = pendingByStore.get(store) ?? new Map<string, Set<SplitRollback>>()
  pendingByStore.set(store, tabs)
  const key = JSON.stringify([hostId, tab.workspace, tab.tabId])
  const pending = tabs.get(key) ?? new Set<SplitRollback>()
  tabs.set(key, pending)
  pending.add(rollback)
  rollback.pending = pending
  return () => {
    pending.delete(rollback)
    delete rollback.pending
    if (!pending.size) {
      tabs.delete(key)
    }
  }
}

/** A resize or move breaks the chain. Later provisional splits alone can be undone in either order. */
export function planSplitWithdrawal(
  rollback: SplitRollback,
  leafId: string,
  current: TerminalPaneLayoutNode | null | undefined
): { root: TerminalPaneLayoutNode; commit: () => void } | undefined {
  if (!rollback.before || !rollback.admitted || !current) {
    return undefined
  }
  let expected = rollback.admitted
  let root = rollback.before
  const later: {
    split: SplitRollback
    before: TerminalPaneLayoutNode
    admitted: TerminalPaneLayoutNode
  }[] = []
  for (const next of rollback.pending ?? []) {
    if (next === rollback || !next.admitted || !isDeepStrictEqual(next.before, expected)) {
      continue
    }
    const admitted = removeLayoutLeaf(next.admitted, leafId, true)
    if (!admitted || admitted === next.admitted) {
      return undefined
    }
    later.push({ split: next, before: root, admitted })
    root = admitted
    expected = next.admitted
  }
  if (!isDeepStrictEqual(current, expected)) {
    return undefined
  }
  return {
    root,
    commit() {
      for (const { split, before, admitted } of later) {
        split.before = before
        split.admitted = admitted
      }
    }
  }
}
