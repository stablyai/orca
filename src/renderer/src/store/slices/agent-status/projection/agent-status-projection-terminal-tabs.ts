import type { AppState } from '../../../types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { readTabMapChanges } from '../../../record-transitions/keyed-record-change-reads'
import { collectOwnKeys, resolveRepeatedTabOwners } from './agent-status-projection-key-diff'

type TerminalTabTopologyDraft = {
  nextTabs: Map<string, TerminalTab | null>
  nextTabOwners: Map<string, string | null>
  changedTabs: Set<string>
  bindingTabs: Set<string>
}

/** Stages the terminal tabs of every workspace bucket that changed since the last projection. */
export function stageTerminalTabTopology(
  tabsByWorktree: AppState['tabsByWorktree'],
  previousTabsByWorktree: AppState['tabsByWorktree'] | undefined,
  { nextTabs, nextTabOwners, changedTabs, bindingTabs }: TerminalTabTopologyDraft
): void {
  const diff = previousTabsByWorktree
    ? readTabMapChanges(tabsByWorktree, previousTabsByWorktree)
    : null
  const owners =
    diff?.kind === 'addressed'
      ? diff.workspaceIds
      : collectOwnKeys(previousTabsByWorktree, tabsByWorktree)
  let skippedUnchanged = false
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    for (const owner of owners) {
      const prevOwnerTabs = previousTabsByWorktree?.[owner]
      const nextOwnerTabs = tabsByWorktree[owner]
      if (prevOwnerTabs === nextOwnerTabs) {
        skippedUnchanged = true
        continue
      }
      if (prevOwnerTabs) {
        for (const tab of prevOwnerTabs) {
          if (diff?.kind === 'addressed' && !diff.tabIds.has(tab.id)) {
            continue
          }
          nextTabs.set(tab.id, null)
          nextTabOwners.set(tab.id, null)
          changedTabs.add(tab.id)
          bindingTabs.add(tab.id)
        }
      }
    }
    // Insert after every removal: a tab moved between workspaces in one write keeps its row.
    for (const owner of owners) {
      const nextOwnerTabs = tabsByWorktree[owner]
      if (previousTabsByWorktree?.[owner] === nextOwnerTabs) {
        continue
      }
      if (nextOwnerTabs) {
        for (const tab of nextOwnerTabs) {
          if (diff?.kind === 'addressed' && !diff.tabIds.has(tab.id)) {
            continue
          }
          nextTabs.set(tab.id, tab)
          nextTabOwners.set(tab.id, owner)
          changedTabs.add(tab.id)
          bindingTabs.add(tab.id)
        }
      }
    }
  } else {
    for (const owner of owners) {
      const prevOwnerTabs = previousTabsByWorktree?.[owner]
      const nextOwnerTabs = tabsByWorktree[owner]
      if (prevOwnerTabs === nextOwnerTabs) {
        skippedUnchanged = true
        continue
      }
      if (prevOwnerTabs) {
        for (const tab of prevOwnerTabs) {
          if (diff?.kind === 'addressed' && !diff.tabIds.has(tab.id)) {
            continue
          }
          nextTabs.set(tab.id, null)
          nextTabOwners.set(tab.id, null)
          changedTabs.add(tab.id)
          bindingTabs.add(tab.id)
        }
      }
      if (nextOwnerTabs) {
        for (const tab of nextOwnerTabs) {
          if (diff?.kind === 'addressed' && !diff.tabIds.has(tab.id)) {
            continue
          }
          nextTabs.set(tab.id, tab)
          nextTabOwners.set(tab.id, owner)
          changedTabs.add(tab.id)
          bindingTabs.add(tab.id)
        }
      }
    }
  }
  if (skippedUnchanged && diff?.kind !== 'addressed' && nextTabs.size > 0) {
    resolveRepeatedTabOwners(tabsByWorktree, nextTabs, nextTabOwners)
  }
}
