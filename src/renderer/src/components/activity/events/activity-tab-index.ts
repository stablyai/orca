import { readTabRowChanges } from '@/store/record-transitions/keyed-tab-row-changes'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import {
  activityHostTabId,
  buildActivityTabContext,
  buildActivityTabHostIndex,
  terminalTabFromAgentSessionTab,
  type ActivityTabContext,
  type ActivityTabHostIndex
} from './activity-event-builder-context'

type TabInputs = Pick<
  BuildActivityEventsArgs,
  'tabsByWorktree' | 'unifiedTabsByWorktree' | 'chatNames'
>

export type ActivityTabIndexes = TabInputs & {
  context: Map<string, ActivityTabContext>
  hosts: ActivityTabHostIndex
  duplicates: Set<string>
}

type HostPatch = Map<string, Map<string, ExecutionHostId | undefined>>
const NO_UNIFIED_TABS: Record<string, Tab[]> = {}
const NO_CHANGES: ReadonlySet<string> = new Set()

type TabEdit<T> = { worktreeId: string; before: T | undefined; after: T | undefined }

function tabEdits<T extends { id: string }>(
  next: Record<string, T[]>,
  previous: Record<string, T[]>,
  duplicates: ReadonlySet<string>
): TabEdit<T>[] | null {
  const rows = readTabRowChanges(next, previous)
  const edits: TabEdit<T>[] = []
  if (rows !== 'unknown') {
    for (const [worktreeId, changes] of rows ?? []) {
      for (const change of changes.values()) {
        edits.push({ worktreeId, ...change })
      }
    }
    return edits
  }
  // Unannotated buckets can also reorder workspaces, changing a duplicate's winner.
  if (duplicates.size) {
    return null
  }
  for (const worktreeId of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    const before = Object.hasOwn(previous, worktreeId) ? previous[worktreeId] : []
    const after = Object.hasOwn(next, worktreeId) ? next[worktreeId] : []
    if (before === after) {
      continue
    }
    // Keep the shared prefix and suffix out of the patch for a splice anywhere in a bucket.
    let start = 0
    let oldEnd = before.length
    let newEnd = after.length
    while (start < oldEnd && start < newEnd && before[start] === after[start]) {
      start++
    }
    while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
      oldEnd--
      newEnd--
    }
    for (let i = start; i < Math.max(oldEnd, newEnd); i++) {
      const oldTab = i < oldEnd ? before[i] : undefined
      const newTab = i < newEnd ? after[i] : undefined
      if (oldTab !== newTab) {
        edits.push({ worktreeId, before: oldTab, after: newTab })
      }
    }
  }
  return edits
}

function occupied<T>(
  id: string,
  patch: ReadonlyMap<string, T | undefined>,
  current: ReadonlyMap<string, unknown> | undefined
): boolean {
  return patch.has(id) ? patch.get(id) !== undefined : !!current?.has(id)
}

function patchActivityTabIndexes(
  next: TabInputs,
  previous: ActivityTabIndexes
): Set<string> | null {
  if (previous.chatNames !== next.chatNames) {
    return null
  }
  const { duplicates } = previous
  const terminal = tabEdits(next.tabsByWorktree, previous.tabsByWorktree, duplicates)
  const unified = tabEdits(
    next.unifiedTabsByWorktree ?? NO_UNIFIED_TABS,
    previous.unifiedTabsByWorktree ?? NO_UNIFIED_TABS,
    duplicates
  )
  if (!terminal || !unified) {
    return null
  }
  const contexts = new Map<string, ActivityTabContext | undefined>()
  const hosts: HostPatch = new Map()
  // Remove before adding so moves across buckets work in either workspace order.
  for (const side of ['before', 'after'] as const) {
    const adding = side === 'after'
    for (const edit of terminal) {
      const tab = edit[side]
      if (!tab) {
        continue
      }
      const { id } = tab
      if (duplicates.has(id) || (adding && occupied(id, contexts, previous.context))) {
        return null
      }
      contexts.set(id, adding ? { worktreeId: edit.worktreeId, tab } : undefined)
    }
    for (const edit of unified) {
      const tab = edit[side]
      if (!tab) {
        continue
      }
      const { worktreeId } = edit
      if (tab.contentType === 'agent-session') {
        const { id } = tab
        if (duplicates.has(id) || (adding && occupied(id, contexts, previous.context))) {
          return null
        }
        contexts.set(
          id,
          adding
            ? { worktreeId, tab: terminalTabFromAgentSessionTab(tab, next.chatNames) }
            : undefined
        )
      }
      const tabId = activityHostTabId(tab)
      if (tabId === undefined || !tab.executionHostId) {
        continue
      }
      let bucket = hosts.get(worktreeId)
      if (!bucket) {
        bucket = new Map()
        hosts.set(worktreeId, bucket)
      }
      if (
        duplicates.has(tabId) ||
        (adding && occupied(tabId, bucket, previous.hosts.get(worktreeId)))
      ) {
        return null
      }
      bucket.set(tabId, adding ? tab.executionHostId : undefined)
    }
  }

  // Nothing mutates until all potentially ambiguous winners have been checked.
  const changed = new Set<string>()
  for (const [id, value] of contexts) {
    const prior = previous.context.get(id)
    if (prior?.tab !== value?.tab || prior?.worktreeId !== value?.worktreeId) {
      changed.add(id)
      if (value) {
        previous.context.set(id, value)
      } else {
        previous.context.delete(id)
      }
    }
  }
  for (const [worktreeId, patch] of hosts) {
    const bucket = previous.hosts.get(worktreeId) ?? new Map<string, ExecutionHostId | null>()
    for (const [id, host] of patch) {
      if (bucket.get(id) === host) {
        continue
      }
      changed.add(id)
      if (host !== undefined) {
        bucket.set(id, host)
      } else {
        bucket.delete(id)
      }
    }
    if (bucket.size) {
      previous.hosts.set(worktreeId, bucket)
    } else {
      previous.hosts.delete(worktreeId)
    }
  }
  return changed
}

// Unannotated writes and duplicate winners require resolving tab order, never a status scan.
function changedTabs(previous: ActivityTabIndexes, next: ActivityTabIndexes): Set<string> {
  const changed = new Set<string>()
  for (const [id, old] of previous.context) {
    const current = next.context.get(id)
    if (current?.tab !== old.tab || current.worktreeId !== old.worktreeId) {
      changed.add(id)
    }
  }
  for (const id of next.context.keys()) {
    if (!previous.context.has(id)) {
      changed.add(id)
    }
  }
  for (const [a, b] of [
    [previous, next],
    [next, previous]
  ]) {
    for (const [worktreeId, bucket] of a.hosts) {
      const other = b.hosts.get(worktreeId)
      for (const [id, host] of bucket) {
        if (other?.get(id) !== host) {
          changed.add(id)
        }
      }
    }
  }
  return changed
}

export function resolveActivityTabIndexes(
  { tabsByWorktree, unifiedTabsByWorktree, chatNames }: TabInputs,
  cache: { tabs?: ActivityTabIndexes } | undefined
): { indexes: ActivityTabIndexes; changedTabIds: ReadonlySet<string> | null } {
  const previous = cache?.tabs
  if (
    previous &&
    previous.tabsByWorktree === tabsByWorktree &&
    previous.unifiedTabsByWorktree === unifiedTabsByWorktree &&
    previous.chatNames === chatNames
  ) {
    return { indexes: previous, changedTabIds: NO_CHANGES }
  }
  const inputs = { tabsByWorktree, unifiedTabsByWorktree, chatNames }
  if (previous) {
    const changedTabIds = patchActivityTabIndexes(inputs, previous)
    if (changedTabIds) {
      Object.assign(previous, inputs)
      return { indexes: previous, changedTabIds }
    }
  }
  const duplicates = new Set<string>()
  const indexes = {
    ...inputs,
    context: buildActivityTabContext(tabsByWorktree, unifiedTabsByWorktree, chatNames, duplicates),
    hosts: buildActivityTabHostIndex(unifiedTabsByWorktree, duplicates),
    duplicates
  }
  if (cache) {
    cache.tabs = indexes
  }
  return { indexes, changedTabIds: previous ? changedTabs(previous, indexes) : null }
}
