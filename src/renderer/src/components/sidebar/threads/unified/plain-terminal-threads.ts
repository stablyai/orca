import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { isRestoredLineage } from '#shared/agent-status/contracts/agent-status-types'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { resolveTerminalTabTitle } from '#shared/workspace-layout/tab-groups/tab-title-resolution'
import type { Worktree } from '#shared/worktree/types'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { shallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { ActivityThreadSnapshot } from '../../../activity/threads/activity-thread-projection'
import type { SidebarThread } from '../thread-record'
import { inventoryChanges, runtimeWorkerTabIds } from '../thread-inventory-changes'

type UnreadTabs = AppState['unreadTerminalTabs']
type TerminalOptions = { cardsShown: boolean; listsTerminals: boolean }
type TerminalRows = {
  rows: SidebarThread[]
  titlePanes: Map<string, string>
  titleAgents: Map<string, SidebarThread['agentType']>
}

const rowByTab = new WeakMap<SidebarThread['tab'], SidebarThread>()
const boundRows = new WeakMap<SidebarThread, SidebarThread>()

function withBell(row: SidebarThread, unread: boolean): SidebarThread {
  if (row.unread === unread) {
    return row
  }
  const next = { ...row, unread }
  rowByTab.set(row.tab, next)
  return next
}

export const plainTerminalKey = (tabId: string) => `shell-${tabId}`

export function bindTitlePane(thread: SidebarThread, { titlePanes, titleAgents }: TerminalRows) {
  const paneKey = titlePanes.get(thread.paneKey)
  if (!paneKey) {
    return thread
  }
  const agentType = titleAgents.get(paneKey) ?? thread.agentType
  const previous = boundRows.get(thread)
  if (previous?.paneKey === paneKey && previous.agentType === agentType) {
    return previous
  }
  const bound = { ...thread, agentType, paneKey, tabPaneKey: thread.paneKey }
  boundRows.set(thread, bound)
  return bound
}

function changedTitleAgent(
  keys: ReadonlySet<string>,
  previous: TerminalRows,
  projection: AgentStatusProjection
) {
  for (const key of keys) {
    const agent = previous.titleAgents.get(key)
    if (agent && agent !== projection.row(key)?.agentType) {
      return true
    }
  }
  return false
}

/** Terminals without a reported conversation, including those known only by title. */
export function createPlainTerminalSelector(options: TerminalOptions) {
  type BotCheck = (workspace: Worktree) => boolean
  let previous: ActivityThreadSnapshot['storeData'] | undefined
  let botCheck: BotCheck | undefined
  let title: string | undefined
  let unread: UnreadTabs | undefined
  let cursor = 0
  let workspaceCursor = 0
  let tabRevision = 0
  let result: TerminalRows = { rows: [], titlePanes: new Map(), titleAgents: new Map() }
  const roots = new Map<string, readonly string[]>()
  return (
    store: ActivityThreadSnapshot['storeData'],
    check: BotCheck,
    fallback: string,
    unreadTabs: UnreadTabs
  ) => {
    const { projection } = store.agentStatusByPaneKey
    const sameInputs = previous && botCheck === check && title === fallback
    if (
      sameInputs &&
      previous === store &&
      unread === unreadTabs &&
      cursor === projection.changeCursor() &&
      workspaceCursor === projection.worktreeChanges.cursor() &&
      tabRevision === projection.tabBar().revision
    ) {
      return result
    }
    const statusKeys =
      previous &&
      sameInputs &&
      previous.migrationUnsupportedByPtyId === store.migrationUnsupportedByPtyId &&
      tabRevision === projection.tabBar().revision
        ? inventoryChanges(previous, store, cursor)
        : null
    const touched = statusKeys ? projection.worktreeChanges.since(workspaceCursor) : null
    // A title-only agent may enter or leave the displayed roots without a status.
    let rebuild = !touched || !statusKeys || changedTitleAgent(statusKeys, result, projection)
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
      const next = plainTerminalThreads(store, check, fallback, unreadTabs, roots, options)
      if (
        !shallow(next.rows, result.rows) ||
        !shallow(next.titlePanes, result.titlePanes) ||
        !shallow(next.titleAgents, result.titleAgents)
      ) {
        result = next
      }
    } else if (unread !== unreadTabs) {
      const rows = result.rows.map((row) => withBell(row, Boolean(unreadTabs[row.tab.id])))
      if (!shallow(rows, result.rows)) {
        result = { ...result, rows }
      }
    }
    previous = store
    botCheck = check
    title = fallback
    unread = unreadTabs
    cursor = projection.changeCursor()
    workspaceCursor = projection.worktreeChanges.cursor()
    tabRevision = projection.tabBar().revision
    return result
  }
}

// The only title in a split can belong to a sibling of the launch.
function launchPane(
  tab: SidebarThread['tab'],
  titlePane: string | null | undefined,
  projection: AgentStatusProjection
) {
  const reserved = tab.agentLaunchPane?.leafId
  if (reserved) {
    return isTerminalLeafId(reserved) ? makePaneKey(tab.id, reserved) : undefined
  }
  return titlePane && !projection.tabBar().nativeChatTabWideFallbackUnsafeTabsById[tab.id]
    ? titlePane
    : undefined
}

function plainTerminalThreads(
  store: ActivityThreadSnapshot['storeData'],
  isBotWorkspace: (workspace: Worktree) => boolean,
  fallbackTitle: string,
  unreadTabs: UnreadTabs,
  roots: Map<string, readonly string[]>,
  { cardsShown, listsTerminals }: TerminalOptions
): TerminalRows {
  const { projection } = store.agentStatusByPaneKey
  const workerTabs = runtimeWorkerTabIds(store.runtimeAgentOrchestrationByPaneKey)
  const displayedWorkers = new Set<string>()
  const rows: SidebarThread[] = []
  const titlePanes = new Map<string, string>()
  const titleAgents = new Map<string, SidebarThread['agentType']>()
  for (const worktreeId of new Set(getTerminalTabOwners(store.tabsByWorktree).values())) {
    if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      continue
    }
    // Only cards draw an agent known just from a terminal's title; the thread list lists its terminal.
    const displayed = projection.display.roots(worktreeId)
    roots.set(worktreeId, displayed)
    const agentTabs = new Map<string, string | null>()
    for (const key of displayed) {
      const row = projection.row(key)
      if (!row) {
        continue
      }
      const work = row.entry.orchestration
      if (work && !isRestoredLineage(work)) {
        displayedWorkers.add(row.tab.id)
      } else if (row.entry.observation?.origin === 'title') {
        // Never make one agent's button act on a sibling in a split tab.
        agentTabs.set(row.tab.id, agentTabs.has(row.tab.id) ? null : key)
        titleAgents.set(key, row.agentType)
      } else if (cardsShown && listsTerminals) {
        agentTabs.set(row.tab.id, null)
      }
    }
    let hosts: Map<string, ExecutionHostId | undefined> | undefined
    for (const tab of store.tabsByWorktree[worktreeId] ?? []) {
      const titlePane = agentTabs.get(tab.id)
      if (
        workerTabs.has(tab.id) ||
        displayedWorkers.has(tab.id) ||
        !store.agentStatusByPaneKey.keysForTab(tab.id).next().done
      ) {
        continue
      }
      if (tab.launchAgent) {
        const pane = launchPane(tab, titlePane, projection)
        if (pane) {
          titlePanes.set(`launch-${tab.id}`, pane)
        }
        continue
      }
      if ((!listsTerminals && !(cardsShown && titlePane)) || (cardsShown && titlePane === null)) {
        continue
      }
      if (titlePane) {
        titlePanes.set(plainTerminalKey(tab.id), titlePane)
      }
      hosts ??= new Map(
        (store.activityTabs[worktreeId] ?? []).map((item) => [item.entityId, item.executionHostId])
      )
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
      const unread = Boolean(unreadTabs[tab.id])
      const old = rowByTab.get(tab)
      if (old?.worktree === worktree && old.repo === repo && old.paneTitle === paneTitle) {
        rows.push(withBell(old, unread))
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
        unread
      }
      rowByTab.set(tab, row)
      rows.push(row)
    }
  }
  return { rows, titlePanes, titleAgents }
}
