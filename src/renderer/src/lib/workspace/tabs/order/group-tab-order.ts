import {
  toVisibleTabType,
  type Tab,
  type TabGroup
} from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { workspaceEditorFiles } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { AppState } from '../../../../store/types'
import { reconcileTabOrder } from './reconcile-tab-order'

export type VisibleTabRef = {
  type: 'terminal' | 'editor' | 'agent-session' | 'browser' | 'simulator' | 'file-explorer'
  id: string
  tabId?: string
}

export type ActiveTabNavOrderIds = {
  terminalIds?: string[]
  editorIds?: string[]
  browserIds?: string[]
  simulatorIds?: string[]
  fileExplorerIds?: string[]
  agentSessionIds?: string[]
}

/** Match reconciled visible strip order; id activates backing entities, tabId selects split copies, and missing entities are skipped. */
export function getGroupVisibleTabOrder(
  group: TabGroup,
  groupTabs: readonly Tab[],
  terminalEntityIds: ReadonlySet<string>,
  editorEntityIds: ReadonlySet<string>,
  browserEntityIds: ReadonlySet<string>,
  simulatorTabIds: ReadonlySet<string> = new Set(),
  preserveTypeCollisions = false
): VisibleTabRef[] {
  const tabsById = new Map(groupTabs.map((t) => [t.id, t]))
  const toRef = (tab: Tab): VisibleTabRef | null => {
    if (tab.contentType === 'terminal') {
      return terminalEntityIds.has(tab.entityId)
        ? { type: 'terminal', id: tab.entityId, tabId: tab.id }
        : null
    }
    if (tab.contentType === 'browser') {
      return browserEntityIds.has(tab.entityId)
        ? { type: 'browser', id: tab.entityId, tabId: tab.id }
        : null
    }
    if (tab.contentType === 'simulator') {
      return simulatorTabIds.has(tab.id) ? { type: 'simulator', id: tab.id, tabId: tab.id } : null
    }
    if (tab.contentType === 'file-explorer') {
      // Self-backed like a room: the unified tab is the entity, so it cannot be stale.
      return { type: 'file-explorer', id: tab.id, tabId: tab.id }
    }
    if (tab.contentType === 'agent-session' || tab.contentType === 'room') {
      // Structured chat and room tabs are self-backed: the unified tab is the entity, so none can be stale.
      return { type: 'agent-session', id: tab.entityId, tabId: tab.id }
    }
    return editorEntityIds.has(tab.entityId)
      ? { type: 'editor', id: tab.entityId, tabId: tab.id }
      : null
  }
  // Reconcile the strip’s ID domain: terminals/browsers use entities, editors/simulators use unified tabs.
  const visibleIdOf = (tab: Tab): string =>
    tab.contentType === 'terminal' ||
    tab.contentType === 'browser' ||
    tab.contentType === 'agent-session' ||
    tab.contentType === 'room'
      ? tab.entityId
      : tab.id

  if (preserveTypeCollisions) {
    const seenByType = {
      terminal: new Set<string>(),
      editor: new Set<string>(),
      browser: new Set<string>(),
      simulator: new Set<string>(),
      'file-explorer': new Set<string>(),
      'agent-session': new Set<string>()
    }
    const result: VisibleTabRef[] = []
    for (const unifiedId of group.tabOrder) {
      const tab = tabsById.get(unifiedId)
      if (!tab) {
        continue
      }
      const ref = toRef(tab)
      if (!ref || seenByType[ref.type].has(visibleIdOf(tab))) {
        continue
      }
      seenByType[ref.type].add(visibleIdOf(tab))
      result.push(ref)
    }
    return result
  }

  // Match last-write-wins strip maps while keeping one position per visible identity.
  const declaredTabs = group.tabOrder.flatMap((unifiedId) => {
    const tab = tabsById.get(unifiedId)
    return tab ? [tab] : []
  })
  const refByVisibleId = new Map<string, VisibleTabRef>()
  const terminalIds: string[] = []
  const editorIds: string[] = []
  const browserIds: string[] = []
  const simulatorIds: string[] = []
  const fileExplorerIds: string[] = []
  const agentSessionIds: string[] = []
  const idsByType = {
    terminal: terminalIds,
    editor: editorIds,
    browser: browserIds,
    simulator: simulatorIds,
    'file-explorer': fileExplorerIds,
    'agent-session': agentSessionIds
  }
  for (const tab of [...declaredTabs, ...groupTabs]) {
    const visibleId = visibleIdOf(tab)
    const ref = toRef(tab)
    if (!ref) {
      continue
    }
    const existing = refByVisibleId.get(visibleId)
    if (existing) {
      // Match strip type precedence when visible IDs collide across content types.
      const priority = {
        terminal: 0,
        editor: 1,
        browser: 2,
        simulator: 3,
        'file-explorer': 4,
        'agent-session': 5
      } as const
      if (priority[ref.type] > priority[existing.type]) {
        continue
      }
      refByVisibleId.set(visibleId, ref)
      continue
    }
    refByVisibleId.set(visibleId, ref)
    idsByType[ref.type].push(visibleId)
  }

  return reconcileTabOrder(
    declaredTabs.map(visibleIdOf),
    terminalIds,
    editorIds,
    browserIds,
    [...simulatorIds, ...fileExplorerIds],
    agentSessionIds
  ).flatMap((visibleId) => {
    const ref = refByVisibleId.get(visibleId)
    return ref ? [ref] : []
  })
}

/** Prefer active-group ordering; use legacy workspace order only before split-group hydration. */
export function getActiveTabNavOrder(
  state: Pick<
    AppState,
    | 'activeGroupIdByWorktree'
    | 'groupsByWorktree'
    | 'unifiedTabsByWorktree'
    | 'tabBarOrderByWorktree'
    | 'tabsByWorktree'
    | 'openFiles'
    | 'browserTabsByWorktree'
  >,
  worktreeId: string,
  ids: ActiveTabNavOrderIds = {}
): VisibleTabRef[] {
  const terminalIds = ids.terminalIds ?? (state.tabsByWorktree[worktreeId] ?? []).map((t) => t.id)
  const editorIds =
    ids.editorIds ??
    workspaceEditorFiles(state.openFiles, state.unifiedTabsByWorktree[worktreeId]).map((f) => f.id)
  const browserIds =
    ids.browserIds ?? (state.browserTabsByWorktree?.[worktreeId] ?? []).map((t) => t.id)
  const simulatorIds =
    ids.simulatorIds ??
    (state.unifiedTabsByWorktree[worktreeId] ?? [])
      .filter((tab) => tab.contentType === 'simulator')
      .map((tab) => tab.id)
  const fileExplorerIds =
    ids.fileExplorerIds ??
    (state.unifiedTabsByWorktree[worktreeId] ?? [])
      .filter((tab) => tab.contentType === 'file-explorer')
      .map((tab) => tab.id)
  const agentSessionIds =
    ids.agentSessionIds ??
    (state.unifiedTabsByWorktree[worktreeId] ?? [])
      .filter((tab) => toVisibleTabType(tab.contentType) === 'agent-session')
      .map((tab) => tab.id)

  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  const group = activeGroupId
    ? (state.groupsByWorktree[worktreeId] ?? []).find((g) => g.id === activeGroupId)
    : undefined

  if (group) {
    const groupTabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
      (tab) => tab.groupId === group.id
    )
    // Unified terminal tabs render before legacy runtime hydration; keep them cyclable so activation can restore the runtime.
    const groupTerminalIds = new Set([
      ...terminalIds,
      ...groupTabs.filter((tab) => tab.contentType === 'terminal').map((tab) => tab.entityId)
    ])
    return getGroupVisibleTabOrder(
      group,
      groupTabs,
      groupTerminalIds,
      new Set(editorIds),
      new Set(browserIds),
      new Set(simulatorIds)
    )
  }

  const visibleIds = reconcileTabOrder(
    state.tabBarOrderByWorktree[worktreeId],
    terminalIds,
    editorIds,
    browserIds,
    [...simulatorIds, ...fileExplorerIds],
    agentSessionIds
  )
  const terminalIdSet = new Set(terminalIds)
  const editorIdSet = new Set(editorIds)
  const browserIdSet = new Set(browserIds)
  const simulatorIdSet = new Set(simulatorIds)
  const fileExplorerIdSet = new Set(fileExplorerIds)
  const agentSessionIdSet = new Set(agentSessionIds)
  const result: VisibleTabRef[] = []
  for (const id of visibleIds) {
    if (terminalIdSet.has(id)) {
      result.push({ type: 'terminal', id })
    } else if (editorIdSet.has(id)) {
      result.push({ type: 'editor', id })
    } else if (browserIdSet.has(id)) {
      result.push({ type: 'browser', id })
    } else if (simulatorIdSet.has(id)) {
      result.push({ type: 'simulator', id })
    } else if (fileExplorerIdSet.has(id)) {
      result.push({ type: 'file-explorer', id })
    } else if (agentSessionIdSet.has(id)) {
      const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
        (candidate) => candidate.id === id && candidate.contentType === 'agent-session'
      )
      if (tab) {
        result.push({ type: 'agent-session', id: tab.entityId, tabId: tab.id })
      }
    }
  }
  return result
}
