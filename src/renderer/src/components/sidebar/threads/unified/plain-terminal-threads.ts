import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { isRestoredLineage } from '#shared/agent-status/contracts/agent-status-types'
import { parseAgentStatusPaneIdentity } from '#shared/agent-status/identity/agent-status-worktree-attribution'
import { resolveTerminalTabTitle } from '#shared/workspace-layout/tab-groups/tab-title-resolution'
import type { Worktree } from '#shared/worktree/types'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { ActivityThreadSnapshot } from '../../../activity/threads/activity-thread-projection'
import type { SidebarThread } from '../thread-record'
import { inventoryChanges } from '../thread-inventory-changes'

const rowByTab = new WeakMap<SidebarThread['tab'], SidebarThread>()

export const plainTerminalKey = (tabId: string) => `shell-${tabId}`

/** Terminals that no agent row stands for and that belong to no worker. */
export function createPlainTerminalSelector({ cardsShown }: { cardsShown: boolean }) {
  type BotCheck = (workspace: Worktree) => boolean
  let previous: ActivityThreadSnapshot['storeData'] | undefined
  let botCheck: BotCheck | undefined
  let title: string | undefined
  let cursor = 0
  let workspaceCursor = 0
  let rows: SidebarThread[] = []
  let plainTabs = new Set<string>()
  const roots = new Map<string, readonly string[]>()
  return (store: ActivityThreadSnapshot['storeData'], check: BotCheck, fallback: string) => {
    const { projection } = store.agentStatusByPaneKey
    const statusKeys =
      previous && botCheck === check && title === fallback
        ? inventoryChanges(previous, store, cursor)
        : null
    const touched = statusKeys ? projection.worktreeChanges.since(workspaceCursor) : null
    // A title-only agent may enter or leave the displayed roots without a status.
    let rebuild = !touched
    if (!rebuild && statusKeys && statusKeys.size > 0) {
      const owners = getTerminalTabOwners(store.tabsByWorktree)
      for (const key of statusKeys) {
        const tabId = parseAgentStatusPaneIdentity(key)?.tabId
        if (!tabId) {
          continue
        }
        const hasStatus = !store.agentStatusByPaneKey.keysForTab(tabId).next().done
        if (plainTabs.has(tabId)) {
          if (hasStatus) {
            rebuild = true
            break
          }
          continue
        }
        if (hasStatus) {
          continue
        }
        const worktreeId = owners.get(tabId)
        if (!worktreeId || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
          continue
        }
        const tab = store.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
        if (tab && !tab.launchAgent) {
          rebuild = true
          break
        }
      }
    }
    if (!rebuild && touched) {
      for (const id of touched) {
        const before = roots.get(id)
        if (!before) {
          continue
        }
        const after = projection.display.roots(id)
        if (before === after) {
          continue
        }
        // Ordering changes do not affect which terminals have agents.
        const keys = new Set(before)
        if (before.length !== after.length || after.some((key) => !keys.has(key))) {
          rebuild = true
          break
        }
        roots.set(id, after)
      }
    }
    if (rebuild) {
      roots.clear()
      rows = plainTerminalThreads(store, check, fallback, roots, cardsShown)
      plainTabs = new Set(rows.map((row) => row.tab.id))
    }
    previous = store
    botCheck = check
    title = fallback
    cursor = projection.changeCursor()
    workspaceCursor = projection.worktreeChanges.cursor()
    return rows
  }
}

function plainTerminalThreads(
  store: ActivityThreadSnapshot['storeData'],
  isBotWorkspace: (workspace: Worktree) => boolean,
  fallbackTitle: string,
  roots: Map<string, readonly string[]>,
  cardsShown: boolean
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
    // Only cards draw an agent known just from a terminal's title; the thread list lists its terminal.
    const displayed = projection.display.roots(worktreeId)
    roots.set(worktreeId, displayed)
    const agentTabs = new Set(
      displayed.flatMap((key) => {
        const row = projection.row(key)
        const work = row?.entry.orchestration
        return row && (cardsShown || (work && !isRestoredLineage(work))) ? [row.tab.id] : []
      })
    )
    const hosts = new Map<string, ExecutionHostId | undefined>(
      (store.activityTabs[worktreeId] ?? []).map((tab) => [tab.entityId, tab.executionHostId])
    )
    for (const tab of store.tabsByWorktree[worktreeId] ?? []) {
      if (
        tab.launchAgent ||
        agentTabs.has(tab.id) ||
        workerTabs.has(tab.id) ||
        !store.agentStatusByPaneKey.keysForTab(tab.id).next().done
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
