import type { ChatAgentMemory } from '../../../../../../shared/diagnostics/process-stats-types'
import type {
  Metric,
  UnifiedProjectGroup,
  UnifiedSessionRow,
  UnifiedWorktreeRow
} from '../workspace-attribution/resource-usage-merge-types'

import type { Translate } from '@/i18n/use-translate'
import { resourceProjectGroupLabel } from './resource-project-group-label'

export type SortOption = 'memory' | 'cpu' | 'name'

function compareMetricDesc(a: Metric, b: Metric): number {
  // Keep unsampled rows after measured consumers in descending metric sorts.
  if (a === null && b === null) {
    return 0
  }
  if (a === null) {
    return 1
  }
  if (b === null) {
    return -1
  }
  return b - a
}

// Locale order can call distinct ids equal; code units never do.
function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function sortRows<T>(
  list: readonly T[],
  sort: SortOption,
  row: (item: T) => { cpu: Metric; memory: Metric; name: string; id: string }
): T[] {
  return [...list].sort((left, right) => {
    const a = row(left)
    const b = row(right)
    const byOption =
      sort === 'memory'
        ? compareMetricDesc(a.memory, b.memory)
        : sort === 'cpu'
          ? compareMetricDesc(a.cpu, b.cpu)
          : a.name.localeCompare(b.name)
    // Ties keep a fixed order, whichever source a row came from.
    return byOption || compareCodeUnits(a.id, b.id)
  })
}

const chatRow = (chat: ChatAgentMemory) => ({
  cpu: chat.cpu,
  memory: chat.memory,
  name: chat.name?.trim() || chat.agent,
  id: chat.agentSessionId
})

const sessionRow = (session: UnifiedSessionRow) => ({
  cpu: session.cpu,
  memory: session.memory,
  name: session.label,
  id: session.sessionId
})

// The merge keeps an unchanged chat array, so its sorted copy is reused and ChatRows skips the render.
const sortedChats = new WeakMap<
  readonly ChatAgentMemory[],
  { sort: SortOption; sorted: ChatAgentMemory[] }
>()

function sortChats(chats: readonly ChatAgentMemory[], sort: SortOption): ChatAgentMemory[] {
  const cached = sortedChats.get(chats)
  if (cached?.sort === sort) {
    return cached.sorted
  }
  const sorted = sortRows(chats, sort, chatRow)
  sortedChats.set(chats, { sort, sorted })
  return sorted
}

// Keyed by the merged row, which an unchanged workspace keeps, so its memoized rows keep their props.
const sortedChildren = new WeakMap<
  UnifiedWorktreeRow,
  { sort: SortOption; sorted: UnifiedWorktreeRow }
>()

/** A workspace with its chats and terminals in the header's sort order. */
function withSortedChildren(worktree: UnifiedWorktreeRow, sort: SortOption): UnifiedWorktreeRow {
  const cached = sortedChildren.get(worktree)
  if (cached?.sort === sort) {
    return cached.sorted
  }
  const sorted = {
    ...worktree,
    chats: worktree.chats && sortChats(worktree.chats, sort),
    sessions: sortRows(worktree.sessions, sort, sessionRow)
  }
  sortedChildren.set(worktree, { sort, sorted })
  return sorted
}

export function sortWorktrees(
  list: readonly UnifiedWorktreeRow[],
  sort: SortOption
): UnifiedWorktreeRow[] {
  return sortRows(list, sort, (wt) => ({
    cpu: wt.cpu,
    memory: wt.memory,
    name: wt.worktreeName,
    id: wt.worktreeId
  })).map((wt) => withSortedChildren(wt, sort))
}

/** Projects sort by the label their row shows, so "~" sorts as "Home folder". */
export function sortProjectGroups(
  groups: readonly UnifiedProjectGroup[],
  sort: SortOption,
  t?: Translate
): UnifiedProjectGroup[] {
  return sortRows(groups, sort, (group) => ({
    cpu: group.cpu,
    memory: group.memory,
    name: resourceProjectGroupLabel(group.repoName, t),
    id: group.repoId
  }))
}
