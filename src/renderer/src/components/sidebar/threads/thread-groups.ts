import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { THREAD_HOME_GROUP_PREFIX } from '#shared/folder-workspaces/thread-home'
import type { Repo } from '#shared/repository/repo-types'
import type { ThreadGroupBy } from '#shared/settings/thread-row-display'
import type { SidebarThread } from './thread-history'

export type ActiveThreadGroupBy = Exclude<ThreadGroupBy, 'none'>

export type ThreadGroupDescriptor = {
  key: string
  kind: 'home' | 'project' | 'workspace'
  label: string
  sublabel?: string
  repo: Repo | null
}

export type ThreadListRow =
  | {
      kind: 'group-header'
      key: string
      collapseKey: string
      group: ThreadGroupDescriptor
      count: number
      collapsed: boolean
      containsSelected: boolean
      first: boolean
    }
  | {
      kind: 'thread'
      key: string
      entry: SidebarThread | string
    }

const THREAD_GROUP_COLLAPSE_PREFIX = 'threads-group:'

export function isHomeThread(thread: Pick<SidebarThread, 'worktree'>): boolean {
  const groupId = projectGroupIdFromRepoId(thread.worktree.repoId)
  return Boolean(groupId?.startsWith(THREAD_HOME_GROUP_PREFIX))
}

export function threadGroupCollapseKey(groupBy: ActiveThreadGroupBy, groupKey: string): string {
  return `${THREAD_GROUP_COLLAPSE_PREFIX}${groupBy}:${groupKey}`
}

function workspaceNameForThread(thread: SidebarThread, fallbackLabel: string): string {
  return (
    thread.worktree.displayName?.trim() ||
    thread.worktree.branch?.trim() ||
    thread.repo?.displayName?.trim() ||
    fallbackLabel
  )
}

export function resolveThreadGroup(
  thread: SidebarThread,
  groupBy: ActiveThreadGroupBy,
  labels: { home: string; fallback: string }
): ThreadGroupDescriptor {
  if (isHomeThread(thread)) {
    return {
      key: 'home',
      kind: 'home',
      label: labels.home,
      repo: null
    }
  }
  const hostId = getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
  if (groupBy === 'project') {
    if (thread.repo) {
      return {
        key: `project:${hostId}:${thread.repo.id}`,
        kind: 'project',
        label: thread.repo.displayName,
        repo: thread.repo
      }
    }
    return {
      key: `workspace:${hostId}:${thread.worktree.id}`,
      kind: 'workspace',
      label: workspaceNameForThread(thread, labels.fallback),
      repo: null
    }
  }
  const workspaceLabel = workspaceNameForThread(thread, labels.fallback)
  const repoName = thread.repo?.displayName?.trim()
  return {
    key: `workspace:${hostId}:${thread.worktree.id}`,
    kind: 'workspace',
    label: workspaceLabel,
    sublabel: repoName && repoName !== workspaceLabel ? repoName : undefined,
    repo: thread.repo
  }
}

export function buildGroupedThreadRows({
  orderedRows,
  current,
  groupBy,
  collapsedGroups,
  selectedKey,
  labels
}: {
  orderedRows: readonly (SidebarThread | string)[]
  current: ReadonlyMap<string, SidebarThread>
  groupBy: ActiveThreadGroupBy
  collapsedGroups: ReadonlySet<string>
  selectedKey?: string
  labels: { home: string; fallback: string }
}) {
  const groups: {
    group: ThreadGroupDescriptor
    entries: { key: string; entry: SidebarThread | string }[]
  }[] = []
  const groupIndexByKey = new Map<string, number>()
  let selectedGroupKey: string | undefined

  for (const entry of orderedRows) {
    const key = typeof entry === 'string' ? entry : entry.paneKey
    const thread = typeof entry === 'string' ? current.get(entry) : entry
    if (!thread) {
      continue
    }
    const group = resolveThreadGroup(thread, groupBy, labels)
    if (key === selectedKey) {
      selectedGroupKey = group.key
    }
    const existingIndex = groupIndexByKey.get(group.key)
    if (existingIndex === undefined) {
      groupIndexByKey.set(group.key, groups.length)
      groups.push({ group, entries: [{ key, entry }] })
      continue
    }
    groups[existingIndex].entries.push({ key, entry })
  }

  const rows: ThreadListRow[] = []
  const headerKeys = new Set<string>()
  let activeRowKey: string | undefined
  for (const [index, { group, entries }] of groups.entries()) {
    const headerKey = `group:${group.key}`
    headerKeys.add(headerKey)
    const collapseKey = threadGroupCollapseKey(groupBy, group.key)
    const collapsed = collapsedGroups.has(collapseKey)
    const selectedGroup = group.key === selectedGroupKey
    if (selectedGroup) {
      activeRowKey = collapsed ? headerKey : selectedKey
    }
    rows.push({
      kind: 'group-header',
      key: headerKey,
      collapseKey,
      group,
      count: entries.length,
      collapsed,
      containsSelected: collapsed && selectedGroup,
      first: index === 0
    })
    if (!collapsed) {
      for (const item of entries) {
        rows.push({
          kind: 'thread',
          key: item.key,
          entry: item.entry
        })
      }
    }
  }
  return { rows, headerKeys, activeRowKey, selectedGroupKey }
}
