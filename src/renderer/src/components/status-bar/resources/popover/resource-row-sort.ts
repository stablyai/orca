import type { ChatAgentMemory } from '#shared/diagnostics/process-stats-types'
import type {
  UnifiedProjectGroup,
  UnifiedSessionRow,
  UnifiedWorktreeRow
} from '../workspace-attribution/resource-usage-merge-types'

import type { Translate } from '@/i18n/use-translate'
import { resourceChatName } from './resource-chat-name'
import { resourceChatExecutionHostId } from './resource-usage-chat-row'
import { resourceProjectGroupLabel } from './resource-project-group-label'
import {
  sortResourceRows as sortRows,
  type ResourceSortOption
} from '#shared/diagnostics/resource-row-order'
import { hostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'

export type SortOption = ResourceSortOption

const sessionRow = (session: UnifiedSessionRow) => ({
  cpu: session.cpu,
  memory: session.memory,
  name: session.label,
  id: session.sessionId
})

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
  const sorted = sortRows(chats, sort, (chat) => ({
    cpu: chat.cpu,
    memory: chat.memory,
    name: resourceChatName(chat, executionHostId),
    id: chat.agentSessionId
  }))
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
    sessions: sortRows(worktree.sessions, sort, sessionRow)
  }
  sortedChildren.set(worktree, { sort, agentsVersion, sorted })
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
