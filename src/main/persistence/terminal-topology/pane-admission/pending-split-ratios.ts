import { isDeepStrictEqual } from 'node:util'
import { insertPaneSplit } from '#shared/workspace-layout/commands/workspace-layout-pane-commands'
import type { TerminalPaneLayoutNode } from '#shared/workspace-layout/terminal-tab-types'
import { removeLayoutLeaf } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { CommandOf } from '#shared/workspace-layout/workspace-layout-command-types'

type SplitStart = CommandOf<'splitPane'> & { newLeafId: string }
type PendingSplits = Map<SplitRollback, SplitStart>

export type SplitRollback = {
  before?: TerminalPaneLayoutNode
  admitted?: TerminalPaneLayoutNode
  pending?: PendingSplits
}

const pendingByStore = new WeakMap<object, Map<string, PendingSplits>>()

/** A later split that finishes first can still be needed to undo an earlier one. */
export function trackSplitRatios(
  store: object,
  hostId: string | undefined,
  tab: SplitStart,
  rollback: SplitRollback
): () => void {
  const tabs = pendingByStore.get(store) ?? new Map<string, PendingSplits>()
  pendingByStore.set(store, tabs)
  const key = JSON.stringify([hostId, tab.workspace, tab.tabId])
  const pending = tabs.get(key) ?? new Map<SplitRollback, SplitStart>()
  tabs.set(key, pending)
  pending.set(rollback, tab)
  rollback.pending = pending
  return () => {
    delete rollback.pending
    for (const start of pending.keys()) {
      if (start.pending) {
        break
      }
      pending.delete(start)
    }
    if (!pending.size && tabs.get(key) === pending) {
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
  for (const [next, command] of rollback.pending ?? []) {
    if (next === rollback || !next.admitted || !isDeepStrictEqual(next.before, expected)) {
      continue
    }
    // Replay on the original proportions. Only a split targeting the missing pane needs promotion.
    const replayed = insertPaneSplit(root, command, command.newLeafId)
    const admitted = replayed === root ? removeLayoutLeaf(next.admitted, leafId, true) : replayed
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
      rollback.pending?.delete(rollback)
      for (const { split, before, admitted } of later) {
        split.before = before
        split.admitted = admitted
      }
    }
  }
}
