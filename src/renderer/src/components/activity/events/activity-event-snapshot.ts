import { mergeNewestFirst } from './activity-event-cap'
import { orderedHeads, type ActivityEventHistoryIndex } from './activity-event-history-index'
import type { CachedActivityEventsResult } from './activity-live-pane-slot-cache'
import { collectOrdered, type OrderedIndex } from './activity-ordered-index'

type LazyCell<T> = () => T

// Share the cell itself across builds, even when neither snapshot has been read yet.
function lazy<T>(compute: () => T): LazyCell<T> {
  let pending: (() => T) | undefined = compute
  let value: T
  return () => {
    if (pending) {
      value = pending()
      pending = undefined
    }
    return value
  }
}

function resolved<T>(value: T): LazyCell<T> {
  return () => value
}

function materialize<T>(tree: OrderedIndex<T>): T[] {
  const entries: T[] = []
  collectOrdered(tree, entries)
  return entries
}

function record<T>(tree: OrderedIndex<{ paneKey: string; value: T }>): Record<string, T> {
  const result: Record<string, T> = {}
  for (const entry of materialize(tree)) {
    result[entry.paneKey] = entry.value
  }
  return result
}

export function patchEventSnapshot(
  index: ActivityEventHistoryIndex,
  previous: CachedActivityEventsResult,
  ...updates: Parameters<ActivityEventHistoryIndex['patch']>
): CachedActivityEventsResult {
  const { workingTree: working, liveSourceTree: live, paneEntrySourceTree: rows } = index
  const { affected, historyChanged, overflowChanged } = index.patch(...updates)
  const { headTree, workingTree, small, liveSourceTree, paneEntrySourceTree } = index
  if (!affected.size) {
    return previous
  }
  const old = previous.cells ?? {
    events: resolved(previous.output.events),
    readOverflow: resolved(previous.output.readOverflow),
    liveAgentByPaneKey: resolved(previous.output.liveAgentByPaneKey),
    paneEntryByPaneKey: resolved(previous.output.paneEntryByPaneKey)
  }
  const cells = {
    events:
      historyChanged || working !== workingTree
        ? lazy(() =>
            mergeNewestFirst(
              small?.events ?? orderedHeads(headTree, false).map((head) => head.value),
              materialize(workingTree).map((item) => item.value)
            )
          )
        : old.events,
    readOverflow: overflowChanged
      ? lazy(() => orderedHeads(headTree, true).map((head) => head.value))
      : old.readOverflow,
    liveAgentByPaneKey:
      live !== liveSourceTree ? lazy(() => record(liveSourceTree)) : old.liveAgentByPaneKey,
    paneEntryByPaneKey:
      rows !== paneEntrySourceTree
        ? lazy(() => record(paneEntrySourceTree))
        : old.paneEntryByPaneKey
  }
  return {
    cells,
    affectedThreadPanes: affected,
    hasAliasedOrDuplicatePaneKey: false,
    output: {
      get events() {
        return cells.events()
      },
      get readOverflow() {
        return cells.readOverflow()
      },
      get liveAgentByPaneKey() {
        return cells.liveAgentByPaneKey()
      },
      get paneEntryByPaneKey() {
        return cells.paneEntryByPaneKey()
      }
    }
  }
}
