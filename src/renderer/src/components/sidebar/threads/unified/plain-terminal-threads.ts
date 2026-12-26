import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { parseAgentStatusPaneIdentity } from '../../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import { resolveTerminalTabTitle } from '../../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { ActivityThreadSnapshot } from '../../../activity/threads/activity-thread-projection'
import type { SidebarThread } from '../thread-record'

// Every agent update rebuilds this list; reusing a tab's row keeps unchanged cards from redrawing.
const rowByTab = new WeakMap<SidebarThread['tab'], SidebarThread>()

export const plainTerminalKey = (tabId: string) => `shell-${tabId}`

/** Terminals that run no agent and belong to no worker. */
export function plainTerminalThreads(
  store: ActivityThreadSnapshot['storeData'],
  isBotWorkspace: (workspace: Worktree) => boolean,
  fallbackTitle: string
): SidebarThread[] {
  const { projection } = store.agentStatusByPaneKey
  const workerTabs = new Set(
    Object.keys(store.runtimeAgentOrchestrationByPaneKey).map(
      (key) => parseAgentStatusPaneIdentity(key)?.tabId
    )
  )
  const rows: SidebarThread[] = []
  for (const worktreeId of new Set(getTerminalTabOwners(store.tabsByWorktree).values())) {
    if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      continue
    }
    // A card also draws agents it knows only from a terminal's title.
    const agentTabs = new Set(
      projection.display.roots(worktreeId).map((key) => projection.row(key)?.tab.id)
    )
    const hosts = new Map<string, ExecutionHostId | undefined>(
      (store.activityTabs[worktreeId] ?? []).map((tab) => [tab.entityId, tab.executionHostId])
    )
    for (const tab of store.tabsByWorktree[worktreeId] ?? []) {
      if (
        tab.launchAgent ||
        agentTabs.has(tab.id) ||
        workerTabs.has(tab.id) ||
        [...store.agentStatusByPaneKey.keysForTab(tab.id)].length > 0
      ) {
        continue
      }
      const worktree = store.getKnownWorktreeById(worktreeId, hosts.get(tab.id))
      if (
        !worktree ||
        worktree.isArchived ||
        worktree.botOwner ||
        worktree.orchestrationProvenance ||
        isBotWorkspace(worktree)
      ) {
        continue
      }
      const host = hosts.get(tab.id) ?? worktree.hostId
      const repo = host
        ? findIndexedRepoOwnerForHost(store.repos, worktree.repoId, host)
        : (store.repoMap.get(worktree.repoId) ?? null)
      const paneTitle = resolveTerminalTabTitle(tab, store.generatedTitlesEnabled, fallbackTitle)
      const old = rowByTab.get(tab)
      if (old?.worktree === worktree && old.repo === repo && old.paneTitle === paneTitle) {
        rows.push(old)
        continue
      }
      const row: SidebarThread = {
        tab,
        paneKey: plainTerminalKey(tab.id),
        plainTerminal: true,
        worktree,
        repo,
        agentType: 'unknown',
        paneTitle,
        currentAgentState: null,
        currentAgentEntry: null,
        latestTimestamp: tab.createdAt,
        latestEvent: null,
        events: [],
        responsePreview: '',
        unread: false
      }
      rowByTab.set(tab, row)
      rows.push(row)
    }
  }
  return rows
}
