import type { AppState } from '@/store/types'
import { getTabIdToWorktreeId } from '@/lib/workspace/tabs/tab-worktree-index'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { createWorktreeRecordSelector } from '@/components/sidebar/workspace-card/activity/worktree-terminal-record-selector'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'

export const EMPTY_TERMINAL_LAYOUTS: Record<string, TerminalLayoutSnapshot | undefined> =
  Object.freeze({})
// Partial test stores need missing maps to behave as stable empty slices.
const EMPTY_RECORD = {}

type WorktreeAgentRowsState = Pick<
  AppState,
  'agentStatusByPaneKey' | 'migrationUnsupportedByPtyId' | 'tabsByWorktree'
> & {
  unifiedTabsByWorktree?: AppState['unifiedTabsByWorktree']
}

type LiveTabWorktreeIndexCache = {
  tabsByWorktree: WorktreeAgentRowsState['tabsByWorktree']
  unifiedTabsByWorktree: WorktreeAgentRowsState['unifiedTabsByWorktree']
  tabIdToWorktreeId: Map<string, string>
}

let liveTabWorktreeIndexCache: LiveTabWorktreeIndexCache | null = null
// Share exact array reuse with WorktreeList so equal epoch-derived rows do not rerender cards.
export function reuseArrayIfEqual<T>(previous: T[] | undefined, next: T[]): T[] {
  if (!previous || previous.length !== next.length) {
    return next
  }
  for (let i = 0; i < next.length; i += 1) {
    if (previous[i] !== next[i]) {
      return next
    }
  }
  return previous
}

export { getTabIdToWorktreeId }

/** Terminal tabs plus agent-session chat tabs: the tab map live status is bucketed by. */
export function getLiveTabIdToWorktreeId(
  tabsByWorktree: WorktreeAgentRowsState['tabsByWorktree'],
  unifiedTabsByWorktree: WorktreeAgentRowsState['unifiedTabsByWorktree']
): Map<string, string> {
  if (
    liveTabWorktreeIndexCache?.tabsByWorktree === tabsByWorktree &&
    liveTabWorktreeIndexCache.unifiedTabsByWorktree === unifiedTabsByWorktree
  ) {
    return liveTabWorktreeIndexCache.tabIdToWorktreeId
  }
  const tabIdToWorktreeId = new Map(getTabIdToWorktreeId(tabsByWorktree))
  for (const [worktreeId, tabs] of Object.entries(unifiedTabsByWorktree ?? {})) {
    for (const tab of tabs) {
      if (tab.contentType === 'agent-session') {
        tabIdToWorktreeId.set(tab.id, worktreeId)
      }
    }
  }
  liveTabWorktreeIndexCache = { tabsByWorktree, unifiedTabsByWorktree, tabIdToWorktreeId }
  return tabIdToWorktreeId
}

const liveOutputs = new WeakMap<
  WorktreeAgentRowsState['agentStatusByPaneKey']['projection'],
  Map<string, { revision: number; entries: AgentStatusEntry[] }>
>()

export function selectLiveAgentStatusEntriesForWorktree(
  state: WorktreeAgentRowsState,
  worktreeId: string
): AgentStatusEntry[] {
  const projection = state.agentStatusByPaneKey.projection
  let outputs = liveOutputs.get(projection)
  if (!outputs) {
    liveOutputs.set(projection, (outputs = new Map()))
  }
  const revision = projection.revision(worktreeId),
    previous = outputs.get(worktreeId)
  if (previous?.revision === revision) {
    return previous.entries
  }
  const entries = projection.entries(worktreeId, state.agentStatusByPaneKey)
  outputs.set(worktreeId, { revision, entries })
  return entries
}

export const selectTerminalLayoutsForWorktree = createWorktreeRecordSelector<
  Pick<AppState, 'tabsByWorktree' | 'terminalLayoutsByTabId'>,
  Record<string, TerminalLayoutSnapshot | undefined>
>({
  readTabs: (state) => state.tabsByWorktree ?? EMPTY_RECORD,
  readRecords: (state) => state.terminalLayoutsByTabId ?? EMPTY_RECORD,
  empty: EMPTY_TERMINAL_LAYOUTS,
  build: (state, worktreeId) => {
    const out: Record<string, TerminalLayoutSnapshot | undefined> = {}
    for (const tab of (state.tabsByWorktree ?? EMPTY_RECORD)[worktreeId] ?? []) {
      out[tab.id] = (state.terminalLayoutsByTabId ?? EMPTY_RECORD)[tab.id]
    }
    return out
  }
})
