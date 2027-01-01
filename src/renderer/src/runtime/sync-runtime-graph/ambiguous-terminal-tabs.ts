import type { AppState } from '@/store/types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'

const ambiguousTerminalTabIdsBySource = new WeakMap<
  AppState['tabsByWorktree'],
  ReadonlySet<string>
>()

type IncrementalAmbiguousState = {
  source: WeakRef<AppState['tabsByWorktree']>
  counts: Map<string, number>
  tabIdsByWorktree: Map<string, readonly string[]>
  ambiguous: ReadonlySet<string>
}

let incrementalAmbiguousState: IncrementalAmbiguousState | null = null

/** IDs occurring more than once cannot address the legacy tab-keyed runtime maps safely. */
export function collectAmbiguousTerminalTabIds(
  tabsByWorktree: AppState['tabsByWorktree']
): ReadonlySet<string> {
  const cached = ambiguousTerminalTabIdsBySource.get(tabsByWorktree)
  if (cached) {
    return cached
  }
  const previousSource = incrementalAmbiguousState?.source.deref()
  if (incrementalAmbiguousState && previousSource) {
    const changes = readRecordChanges(tabsByWorktree, previousSource)
    if (changes?.kind === 'addressed') {
      const ambiguous = updateAmbiguousTerminalTabIds(
        incrementalAmbiguousState,
        tabsByWorktree,
        changes.keys
      )
      ambiguousTerminalTabIdsBySource.set(tabsByWorktree, ambiguous)
      return ambiguous
    }
  }
  const rebuilt = buildAmbiguousTerminalTabIdsState(tabsByWorktree)
  incrementalAmbiguousState = rebuilt
  ambiguousTerminalTabIdsBySource.set(tabsByWorktree, rebuilt.ambiguous)
  return rebuilt.ambiguous
}

function buildAmbiguousTerminalTabIdsState(
  tabsByWorktree: AppState['tabsByWorktree']
): IncrementalAmbiguousState {
  const counts = new Map<string, number>()
  const tabIdsByWorktree = new Map<string, readonly string[]>()
  const ambiguous = new Set<string>()
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    if (!tabs || tabs.length === 0) {
      continue
    }
    const ids: string[] = []
    for (const tab of tabs) {
      ids.push(tab.id)
      const count = (counts.get(tab.id) ?? 0) + 1
      counts.set(tab.id, count)
      if (count === 2) {
        ambiguous.add(tab.id)
      }
    }
    tabIdsByWorktree.set(worktreeId, ids)
  }
  return {
    source: new WeakRef(tabsByWorktree),
    counts,
    tabIdsByWorktree,
    ambiguous
  }
}

function updateAmbiguousTerminalTabIds(
  state: IncrementalAmbiguousState,
  tabsByWorktree: AppState['tabsByWorktree'],
  changedWorktrees: ReadonlySet<string>
): ReadonlySet<string> {
  let nextAmbiguous: Set<string> | null = null
  const ensureMutableAmbiguous = () => (nextAmbiguous ??= new Set(state.ambiguous))
  for (const worktreeId of changedWorktrees) {
    const previousIds = state.tabIdsByWorktree.get(worktreeId)
    if (previousIds) {
      for (const tabId of previousIds) {
        const count = (state.counts.get(tabId) ?? 0) - 1
        if (count <= 0) {
          state.counts.delete(tabId)
        } else {
          state.counts.set(tabId, count)
          if (count === 1) {
            ensureMutableAmbiguous().delete(tabId)
          }
        }
      }
    }
    const nextTabs = Object.hasOwn(tabsByWorktree, worktreeId)
      ? tabsByWorktree[worktreeId]
      : undefined
    if (nextTabs && nextTabs.length > 0) {
      const nextIds: string[] = []
      for (const tab of nextTabs) {
        nextIds.push(tab.id)
        const count = (state.counts.get(tab.id) ?? 0) + 1
        state.counts.set(tab.id, count)
        if (count === 2) {
          ensureMutableAmbiguous().add(tab.id)
        }
      }
      state.tabIdsByWorktree.set(worktreeId, nextIds)
    } else {
      state.tabIdsByWorktree.delete(worktreeId)
    }
  }
  state.source = new WeakRef(tabsByWorktree)
  if (nextAmbiguous) {
    state.ambiguous = nextAmbiguous
  }
  return state.ambiguous
}
