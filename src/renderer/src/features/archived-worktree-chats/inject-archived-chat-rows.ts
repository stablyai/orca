import type { ArchivedWorktreeChatEntry } from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { HostSectionRow } from '../../../../shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeGroupBy } from '../../../../shared/sidebar-list/row-types'

export type ArchivedChatsToggleRow = {
  type: 'archived-chats-toggle'
  key: string
  groupKey: string
  repoId: string
  hostId?: ExecutionHostId
  count: number
  expanded: boolean
  groupDepth: number
}

export type ArchivedChatItemRow = {
  type: 'archived-chat-item'
  key: string
  groupKey: string
  entry: ArchivedWorktreeChatEntry
  groupDepth: number
}

export type ArchivedChatRenderRow = ArchivedChatsToggleRow | ArchivedChatItemRow

export function archivedChatGroupKey(repoId: string, hostId?: ExecutionHostId): string {
  return hostId ? `${hostId}:${repoId}` : repoId
}

/** Inject per-project collapsible Archived chats rows at the end of each expanded project section. */
export function injectArchivedChatRows<TRow extends HostSectionRow>(args: {
  rows: readonly TRow[]
  entries: readonly ArchivedWorktreeChatEntry[]
  expandedGroupKeys: Readonly<Record<string, boolean>>
  groupBy: WorktreeGroupBy
  collapsedGroups: ReadonlySet<string>
}): (TRow | ArchivedChatRenderRow)[] {
  if (args.groupBy !== 'repo' || args.entries.length === 0) {
    return [...args.rows]
  }

  const hasHostHeaders = args.rows.some((row) => row.type === 'host-header')
  const entriesByRepo = new Map<string, ArchivedWorktreeChatEntry[]>()
  const entriesByHostRepo = new Map<string, ArchivedWorktreeChatEntry[]>()

  for (const entry of args.entries) {
    const repoList = entriesByRepo.get(entry.repoId)
    if (repoList) {
      repoList.push(entry)
    } else {
      entriesByRepo.set(entry.repoId, [entry])
    }
    const hostKey = archivedChatGroupKey(entry.repoId, entry.executionHostId)
    const hostList = entriesByHostRepo.get(hostKey)
    if (hostList) {
      hostList.push(entry)
    } else {
      entriesByHostRepo.set(hostKey, [entry])
    }
  }

  const result: (TRow | ArchivedChatRenderRow)[] = []
  let activeProject: {
    repoId: string
    hostId?: ExecutionHostId
    collapseKey: string
    groupDepth: number
  } | null = null

  const flushActiveProject = (): void => {
    if (!activeProject) {
      return
    }
    const { repoId, hostId, collapseKey, groupDepth } = activeProject
    activeProject = null
    if (args.collapsedGroups.has(collapseKey)) {
      return
    }
    const matching =
      hasHostHeaders && hostId
        ? (entriesByHostRepo.get(archivedChatGroupKey(repoId, hostId)) ?? [])
        : (entriesByRepo.get(repoId) ?? [])
    if (matching.length === 0) {
      return
    }
    const groupKey = archivedChatGroupKey(repoId, hasHostHeaders ? hostId : undefined)
    const expanded = args.expandedGroupKeys[groupKey] === true
    result.push({
      type: 'archived-chats-toggle',
      key: `archived-toggle:${groupKey}`,
      groupKey,
      repoId,
      ...(hasHostHeaders && hostId ? { hostId } : {}),
      count: matching.length,
      expanded,
      groupDepth
    })
    if (expanded) {
      for (const entry of matching) {
        result.push({
          type: 'archived-chat-item',
          key: `archived-item:${groupKey}:${entry.id}`,
          groupKey,
          entry,
          groupDepth
        })
      }
    }
  }

  for (const row of args.rows) {
    if (row.type === 'host-header') {
      flushActiveProject()
      result.push(row)
      continue
    }
    if (row.type === 'header') {
      flushActiveProject()
      result.push(row)
      if (row.icon.kind === 'project' && row.repo) {
        activeProject = {
          repoId: row.repo.id,
          hostId: row.hostId ?? LOCAL_EXECUTION_HOST_ID,
          collapseKey: row.collapseKey ?? row.key,
          groupDepth: row.projectGroupDepth ?? 0
        }
      }
      continue
    }
    result.push(row)
  }

  flushActiveProject()
  return result
}
