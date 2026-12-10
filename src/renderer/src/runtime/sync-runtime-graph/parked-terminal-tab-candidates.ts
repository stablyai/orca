import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'

type UniqueTerminalTabIndex = {
  byId: ReadonlyMap<string, { worktreeId: string; tab: TerminalTab }>
  /** Each tab's position in workspace/tab inventory order. */
  order: ReadonlyMap<string, number>
}

const uniqueTerminalTabIndexBySource = new WeakMap<
  AppState['tabsByWorktree'],
  UniqueTerminalTabIndex
>()

function uniqueTerminalTabIndex(
  tabsByWorktree: AppState['tabsByWorktree']
): UniqueTerminalTabIndex {
  const cached = uniqueTerminalTabIndexBySource.get(tabsByWorktree)
  if (cached) {
    return cached
  }
  const byId = new Map<string, { worktreeId: string; tab: TerminalTab }>()
  const order = new Map<string, number>()
  const duplicates = new Set<string>()
  // A viewed person's tabs are theirs: never this window's parked candidates.
  for (const [worktreeId, tabs] of ownWorkspaceEntries(tabsByWorktree)) {
    for (const tab of tabs) {
      if (duplicates.has(tab.id)) {
        continue
      }
      if (byId.has(tab.id)) {
        byId.delete(tab.id)
        duplicates.add(tab.id)
        continue
      }
      byId.set(tab.id, { worktreeId, tab })
      order.set(tab.id, order.size)
    }
  }
  const index = { byId, order }
  uniqueTerminalTabIndexBySource.set(tabsByWorktree, index)
  return index
}

/** Non-ambiguous terminal tabs by id so parked-PTY publication avoids scanning every workspace. */
export function indexUniqueTerminalTabsById(
  tabsByWorktree: AppState['tabsByWorktree']
): ReadonlyMap<string, { worktreeId: string; tab: TerminalTab }> {
  return uniqueTerminalTabIndex(tabsByWorktree).byId
}

type PtyIdsByLeafId = NonNullable<
  NonNullable<AppState['terminalLayoutsByTabId'][string]>['ptyIdsByLeafId']
>

type TabPtyIdsEntry = {
  ptyIdsByLeafId: PtyIdsByLeafId
  ptyIds: readonly string[]
}

type TerminalTabIdsByPtyIdIndex = {
  // Why: weak so a stale index never pins closed tabs' snapshots (and their scrollback).
  source: WeakRef<AppState['terminalLayoutsByTabId']>
  tabs: Map<string, TabPtyIdsEntry>
  byPtyId: ReadonlyMap<string, readonly string[]>
}

let terminalTabIdsByPtyIdIndex: TerminalTabIdsByPtyIdIndex | null = null

function collectTabPtyIds(ptyIdsByLeafId: PtyIdsByLeafId): string[] {
  const ptyIds: string[] = []
  for (const ptyId of Object.values(ptyIdsByLeafId)) {
    if (typeof ptyId === 'string' && ptyId.length > 0 && !ptyIds.includes(ptyId)) {
      ptyIds.push(ptyId)
    }
  }
  return ptyIds
}

// Why: both lists are deduped, so equal length + containment is set equality; leaf order
// in a re-persisted snapshot can differ without changing PTY membership.
function samePtyIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((ptyId) => b.includes(ptyId))
}

/**
 * True when every saved tab still maps to the same PTY set. Refreshes per-tab refs in place
 * even when it returns false, so callers must rebuild the whole index on false.
 * Reuse keeps the tab order of the record the index was built from.
 */
function reuseTerminalTabIdsByPtyIdIndex(
  index: TerminalTabIdsByPtyIdIndex,
  terminalLayoutsByTabId: AppState['terminalLayoutsByTabId']
): boolean {
  let visited = 0
  for (const [tabId, layout] of Object.entries(terminalLayoutsByTabId)) {
    const ptyIdsByLeafId = layout?.ptyIdsByLeafId
    if (!ptyIdsByLeafId) {
      continue
    }
    visited++
    const prior = index.tabs.get(tabId)
    if (!prior) {
      return false
    }
    if (prior.ptyIdsByLeafId === ptyIdsByLeafId) {
      continue
    }
    if (!samePtyIds(prior.ptyIds, collectTabPtyIds(ptyIdsByLeafId))) {
      return false
    }
    prior.ptyIdsByLeafId = ptyIdsByLeafId
  }
  return visited === index.tabs.size
}

/** Saved layout reverse index (`ptyId -> tabIds`) so parked-tab sync visits only live PTYs. */
export function indexTerminalTabIdsByPtyId(
  terminalLayoutsByTabId: AppState['terminalLayoutsByTabId']
): ReadonlyMap<string, readonly string[]> {
  const index = terminalTabIdsByPtyIdIndex
  if (index?.source.deref() === terminalLayoutsByTabId) {
    return index.byPtyId
  }
  // Why: focus/active-leaf and divider-ratio updates replace the layouts record (and each
  // tab's snapshot) without touching PTY membership; reuse the index instead of rebuilding
  // the reverse map across every saved layout on each graph sync.
  if (index && reuseTerminalTabIdsByPtyIdIndex(index, terminalLayoutsByTabId)) {
    index.source = new WeakRef(terminalLayoutsByTabId)
    return index.byPtyId
  }
  const tabs = new Map<string, TabPtyIdsEntry>()
  const byPtyId = new Map<string, string[]>()
  for (const [tabId, layout] of Object.entries(terminalLayoutsByTabId)) {
    const ptyIdsByLeafId = layout?.ptyIdsByLeafId
    if (!ptyIdsByLeafId) {
      continue
    }
    const ptyIds = collectTabPtyIds(ptyIdsByLeafId)
    tabs.set(tabId, { ptyIdsByLeafId, ptyIds })
    for (const ptyId of ptyIds) {
      const existing = byPtyId.get(ptyId)
      if (!existing) {
        byPtyId.set(ptyId, [tabId])
      } else {
        existing.push(tabId)
      }
    }
  }
  terminalTabIdsByPtyIdIndex = { source: new WeakRef(terminalLayoutsByTabId), tabs, byPtyId }
  return byPtyId
}

/** Unique non-ambiguous tabs that reference at least one live parked-watcher or eager-buffer PTY. */
export function collectLiveUnmountedTerminalTabs(
  state: Pick<AppState, 'tabsByWorktree' | 'terminalLayoutsByTabId'>,
  parkedWatcherPtyIds: ReadonlySet<string>,
  eagerPtyIds: Iterable<string>,
  ambiguousTerminalTabIds: ReadonlySet<string>
): { worktreeId: string; tab: TerminalTab }[] {
  const tabIdsByPtyId = indexTerminalTabIdsByPtyId(state.terminalLayoutsByTabId)
  const { byId: uniqueTabsById, order } = uniqueTerminalTabIndex(state.tabsByWorktree)
  const seenTabIds = new Set<string>()
  const matches: { worktreeId: string; tab: TerminalTab }[] = []
  const addForPtyId = (ptyId: string): void => {
    for (const tabId of tabIdsByPtyId.get(ptyId) ?? []) {
      if (seenTabIds.has(tabId) || ambiguousTerminalTabIds.has(tabId)) {
        continue
      }
      seenTabIds.add(tabId)
      const match = uniqueTabsById.get(tabId)
      if (match) {
        matches.push(match)
      }
    }
  }
  for (const ptyId of parkedWatcherPtyIds) {
    addForPtyId(ptyId)
  }
  for (const ptyId of eagerPtyIds) {
    addForPtyId(ptyId)
  }
  // Why: publish in workspace/tab order, not watcher/eager-buffer encounter order, so an order-only
  // shift never rebuilds main's synced tabs or moves the winner among duplicate PTY aliases.
  return matches.sort((a, b) => order.get(a.tab.id)! - order.get(b.tab.id)!)
}
