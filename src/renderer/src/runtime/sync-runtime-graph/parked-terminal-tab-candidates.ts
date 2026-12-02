import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'

const uniqueTerminalTabsByIdBySource = new WeakMap<
  AppState['tabsByWorktree'],
  ReadonlyMap<string, { worktreeId: string; tab: TerminalTab }>
>()

/** Non-ambiguous terminal tabs by id so parked-PTY publication avoids scanning every workspace. */
export function indexUniqueTerminalTabsById(
  tabsByWorktree: AppState['tabsByWorktree']
): ReadonlyMap<string, { worktreeId: string; tab: TerminalTab }> {
  const cached = uniqueTerminalTabsByIdBySource.get(tabsByWorktree)
  if (cached) {
    return cached
  }
  const byId = new Map<string, { worktreeId: string; tab: TerminalTab }>()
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
    }
  }
  uniqueTerminalTabsByIdBySource.set(tabsByWorktree, byId)
  return byId
}

const terminalTabIdsByPtyIdBySource = new WeakMap<
  AppState['terminalLayoutsByTabId'],
  ReadonlyMap<string, readonly string[]>
>()

/** Saved layout reverse index (`ptyId -> tabIds`) so parked-tab sync visits only live PTYs. */
export function indexTerminalTabIdsByPtyId(
  terminalLayoutsByTabId: AppState['terminalLayoutsByTabId']
): ReadonlyMap<string, readonly string[]> {
  const cached = terminalTabIdsByPtyIdBySource.get(terminalLayoutsByTabId)
  if (cached) {
    return cached
  }
  const byPtyId = new Map<string, string[]>()
  for (const [tabId, layout] of Object.entries(terminalLayoutsByTabId)) {
    const ptyIdsByLeafId = layout?.ptyIdsByLeafId
    if (!ptyIdsByLeafId) {
      continue
    }
    for (const ptyId of Object.values(ptyIdsByLeafId)) {
      if (typeof ptyId !== 'string' || ptyId.length === 0) {
        continue
      }
      const existing = byPtyId.get(ptyId)
      if (!existing) {
        byPtyId.set(ptyId, [tabId])
      } else if (!existing.includes(tabId)) {
        existing.push(tabId)
      }
    }
  }
  terminalTabIdsByPtyIdBySource.set(terminalLayoutsByTabId, byPtyId)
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
  const uniqueTabsById = indexUniqueTerminalTabsById(state.tabsByWorktree)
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
  return matches
}
