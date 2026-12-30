import { parseAgentStatusPaneIdentity } from '#shared/agent-status/identity/agent-status-worktree-attribution'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'

type Store = ActivityThreadSnapshot['storeData']

const memberships = new WeakMap<Store['runtimeAgentOrchestrationByPaneKey'], Set<string>>()

export function runtimeWorkerKeys(runtime: Store['runtimeAgentOrchestrationByPaneKey']) {
  let keys = memberships.get(runtime)
  if (!keys) {
    keys = new Set(Object.keys(runtime))
    memberships.set(runtime, keys)
  }
  return keys
}

const workerTabs = new WeakMap<Store['runtimeAgentOrchestrationByPaneKey'], ReadonlySet<string>>()

export function runtimeWorkerTabIds(
  runtime: Store['runtimeAgentOrchestrationByPaneKey']
): ReadonlySet<string> {
  const cached = workerTabs.get(runtime)
  if (cached) {
    return cached
  }
  const tabs = new Set<string>()
  for (const key of runtimeWorkerKeys(runtime)) {
    const pane = parseAgentStatusPaneIdentity(key)
    if (pane) {
      tabs.add(pane.tabId)
    }
  }
  workerTabs.set(runtime, tabs)
  return tabs
}

function sameWorkers(before: Store, after: Store) {
  if (before.runtimeAgentOrchestrationByPaneKey === after.runtimeAgentOrchestrationByPaneKey) {
    return true
  }
  const keys = runtimeWorkerKeys(before.runtimeAgentOrchestrationByPaneKey)
  const current = runtimeWorkerKeys(after.runtimeAgentOrchestrationByPaneKey)
  if (keys.size !== current.size) {
    return false
  }
  for (const key of keys) {
    if (!current.has(key)) {
      return false
    }
  }
  return true
}

/** A gap, pane addition/removal or ownership change requires a fresh tab inventory. */
export function inventoryChanges(before: Store, store: Store, cursor: number) {
  const statuses = store.agentStatusByPaneKey
  if (
    before.tabsByWorktree !== store.tabsByWorktree ||
    before.activityTabs !== store.activityTabs ||
    before.structuredTabs !== store.structuredTabs ||
    !sameWorkers(before, store) ||
    before.generatedTitlesEnabled !== store.generatedTitlesEnabled ||
    before.repos !== store.repos ||
    selectWorktreesByRepo(before) !== selectWorktreesByRepo(store) ||
    selectDetectedWorktreesByRepo(before) !== selectDetectedWorktreesByRepo(store) ||
    selectFolderWorkspaces(before) !== selectFolderWorkspaces(store) ||
    before.floatingWorkspacePath !== store.floatingWorkspacePath ||
    before.projectGroups !== store.projectGroups ||
    before.catalogConnections !== store.catalogConnections ||
    before.getKnownWorktreeById !== store.getKnownWorktreeById ||
    !statuses.sharesOwner(before.agentStatusByPaneKey) ||
    statuses.replacementCount
  ) {
    return null
  }
  return statuses.projection.changesSince(cursor)
}
