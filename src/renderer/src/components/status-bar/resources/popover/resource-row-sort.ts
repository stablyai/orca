import type { ChatAgentMemory } from '#shared/diagnostics/process-stats-types'
import type {
  Metric,
  UnifiedProjectGroup,
  UnifiedWorktreeRow
} from '../workspace-attribution/resource-usage-merge-types'

import type { Translate } from '@/i18n/use-translate'
import { resourceChatName } from './resource-chat-name'
import { resourceChatExecutionHostId } from './resource-usage-chat-row'
import { resourceProjectGroupLabel } from './resource-project-group-label'
import { hostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { compareCodeUnits } from '#shared/text/compare-code-units'
import { compareNumericLocaleText } from '#shared/i18n/locale-text-collators'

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

function sortRows<T extends { cpu: Metric; memory: Metric }>(
  list: readonly T[],
  sort: SortOption,
  id: (item: T) => string,
  name: (item: T) => string
): T[] {
  // Ties keep a fixed order, whichever source a row came from.
  const byId = (a: T, b: T): number => compareCodeUnits(id(a), id(b))
  if (sort !== 'name') {
    return [...list].sort((a, b) => compareMetricDesc(a[sort], b[sort]) || byId(a, b))
  }
  // Read each name once: a chat's agent label is a scan of the agent catalog.
  return list
    .map((item) => ({ item, name: name(item) }))
    .sort((a, b) => compareNumericLocaleText(a.name, b.name) || byId(a.item, b.item))
    .map(({ item }) => item)
}

// The merge keeps an unchanged chat array, so its sorted copy is reused and ChatRows skips the render.
const sortedChats = new WeakMap<
  readonly ChatAgentMemory[],
  { sort: SortOption; executionHostId: string; agentsVersion: number; sorted: ChatAgentMemory[] }
>()

function sortChats(
  chats: readonly ChatAgentMemory[],
  sort: SortOption,
  executionHostId: string
): ChatAgentMemory[] {
  const agentsVersion = sort === 'name' ? hostStructuredAgentsVersion() : 0
  const cached = sortedChats.get(chats)
  if (
    cached?.sort === sort &&
    cached.executionHostId === executionHostId &&
    cached.agentsVersion === agentsVersion
  ) {
    return cached.sorted
  }
  const sorted = sortRows(
    chats,
    sort,
    (chat) => chat.agentSessionId,
    (chat) => resourceChatName(chat, executionHostId)
  )
  sortedChats.set(chats, { sort, executionHostId, agentsVersion, sorted })
  return sorted
}

// Keyed by the merged row, which an unchanged workspace keeps, so its memoized rows keep their props.
const sortedChildren = new WeakMap<
  UnifiedWorktreeRow,
  { sort: SortOption; agentsVersion: number; sorted: UnifiedWorktreeRow }
>()

/** A workspace with its chats and terminals in the header's sort order. */
function withSortedChildren(worktree: UnifiedWorktreeRow, sort: SortOption): UnifiedWorktreeRow {
  const agentsVersion = sort === 'name' && worktree.chats ? hostStructuredAgentsVersion() : 0
  const cached = sortedChildren.get(worktree)
  if (cached?.sort === sort && cached.agentsVersion === agentsVersion) {
    return cached.sorted
  }
  const executionHostId = worktree.chats
    ? resourceChatExecutionHostId(worktree.runtimeHostId, worktree.worktreeId, worktree.unplaced)
    : undefined
  const sorted = {
    ...worktree,
    chats:
      worktree.chats && executionHostId
        ? sortChats(worktree.chats, sort, executionHostId)
        : undefined,
    sessions: sortRows(
      worktree.sessions,
      sort,
      (session) => session.sessionId,
      (session) => session.label
    )
  }
  sortedChildren.set(worktree, { sort, agentsVersion, sorted })
  return sorted
}

export function sortWorktrees(
  list: readonly UnifiedWorktreeRow[],
  sort: SortOption
): UnifiedWorktreeRow[] {
  return sortRows(
    list,
    sort,
    (wt) => wt.worktreeId,
    (wt) => wt.worktreeName
  ).map((wt) => withSortedChildren(wt, sort))
}

/** Projects sort by the label their row shows, so "~" sorts as "Home folder". */
export function sortProjectGroups(
  groups: readonly UnifiedProjectGroup[],
  sort: SortOption,
  t?: Translate
): UnifiedProjectGroup[] {
  return sortRows(
    groups,
    sort,
    (group) => group.repoId,
    (group) => resourceProjectGroupLabel(group.repoName, t)
  )
}
