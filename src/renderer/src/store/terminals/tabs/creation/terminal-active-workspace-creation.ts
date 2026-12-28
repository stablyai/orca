import type { TabSplitTarget } from '../../../slices/tabs/tabs-slice-contract'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { resolveWorktreeOperationRouteResult } from '@/lib/workspace/ownership/worktree-operation-route'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { workspaceEditorFiles } from '../../../slices/editor/tabs/workspace-editor-files'
import type { TerminalSlice } from '../../terminal-state'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createActiveWorkspaceTerminalActions(
  _set: AppStoreSet,
  get: AppStoreGet
): Pick<TerminalSlice, 'openNewTerminalTabInActiveWorkspace'> {
  return {
    openNewTerminalTabInActiveWorkspace: async (groupId) => {
      const worktreeId = get().activeWorktreeId
      if (worktreeId) {
        await openNewTerminalTabInWorkspace(get, worktreeId, groupId)
      }
    }
  }
}

function terminalInsertionAnchor(
  state: ReturnType<AppStoreGet>,
  worktreeId: string,
  groupId?: string
): string | undefined {
  if (!state.settings?.newTerminalAfterActiveTab) {
    return undefined
  }
  const groups = state.groupsByWorktree[worktreeId]
  const target = groupId ?? state.activeGroupIdByWorktree[worktreeId] ?? groups?.[0]?.id
  const group = groups?.find((item) => item.id === target)
  return group?.activeTabId && group.tabOrder.includes(group.activeTabId)
    ? group.activeTabId
    : undefined
}

// These surfaces have no separate backing record in the strip. Its order uses their tab IDs.
function usesUnifiedId(kind: string): boolean {
  return kind === 'simulator' || kind === 'room' || kind === 'agent-session'
}

// Follow the actual placement, including the pinned boundary.
function previousVisibleTabId(
  state: ReturnType<AppStoreGet>,
  worktreeId: string,
  tabId: string
): string | undefined {
  const order = state.groupsByWorktree[worktreeId]?.find((group) =>
    group.tabOrder.includes(tabId)
  )?.tabOrder
  if (!order) {
    return undefined
  }
  const previous = order[order.indexOf(tabId) - 1]
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (candidate) => candidate.id === previous
  )
  return tab && usesUnifiedId(tab.contentType) ? tab.id : tab?.entityId
}

export async function openNewTerminalTabInWorkspace(
  get: AppStoreGet,
  worktreeId: string,
  groupId?: string,
  options: { split?: TabSplitTarget; shell?: string } = {}
): Promise<void> {
  const { split, shell } = options
  const state = get()
  const afterTabId = split ? undefined : terminalInsertionAnchor(state, worktreeId, groupId)
  const workspaceScope = parseWorkspaceKey(worktreeId)
  const worktreeRoute =
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID || workspaceScope?.type === 'folder'
      ? null
      : resolveWorktreeOperationRouteResult(state, worktreeId)
  if (worktreeRoute && worktreeRoute.kind !== 'resolved') {
    return
  }
  const runtimeEnvironmentId =
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID
      ? null
      : worktreeRoute
        ? worktreeRoute.route.runtimeEnvironmentId
        : runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  if (runtimeEnvironmentId) {
    const splitGroupId = split
      ? state.createEmptySplitGroup(worktreeId, split.sourceGroupId, split.splitDirection)
      : null
    if (split && !splitGroupId) {
      return
    }
    const closeEmptySplit = (): void => {
      if (splitGroupId) {
        get().closeEmptyGroup(worktreeId, splitGroupId)
      }
    }
    try {
      const { createWebRuntimeSessionTerminal } =
        await import('@/runtime/hosted-terminals/creation/web-runtime-terminal-creation')
      await createWebRuntimeSessionTerminal(
        {
          worktreeId,
          environmentId: runtimeEnvironmentId,
          targetGroupId: splitGroupId ?? groupId,
          ...(afterTabId ? { afterTabId } : {}),
          shell,
          activate: true,
          selectWorktree: !split
        },
        { userAct: true }
      )
    } finally {
      // Host acceptance can settle before its tab is mirrored; keep only a populated split.
      closeEmptySplit()
    }
    return
  }
  if (isWebClientLocation() && worktreeId !== FLOATING_TERMINAL_WORKTREE_ID) {
    return
  }
  const terminal = get().createTab(
    worktreeId,
    groupId,
    shell,
    split ? { split } : afterTabId ? { afterTabId } : undefined
  )
  // Main-first creation selects and focuses once main's frame draws the tab.
  if (!(get().tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === terminal.id)) {
    return
  }
  get().setActiveTab(terminal.id)
  get().setActiveTabType('terminal', worktreeId)
  persistTerminalOrder(get, worktreeId, terminal.id, afterTabId)
  focusTerminalTabSurface(terminal.id)
}

function persistTerminalOrder(
  get: AppStoreGet,
  worktreeId: string,
  terminalId: string,
  afterTabId?: string
): void {
  const latest = get()
  const currentTerminals = latest.tabsByWorktree[worktreeId] ?? []
  const currentEditors = workspaceEditorFiles(
    latest.openFiles,
    latest.unifiedTabsByWorktree[worktreeId]
  )
  const currentBrowsers = latest.browserTabsByWorktree[worktreeId] ?? []
  const stored = latest.tabBarOrderByWorktree[worktreeId]
  const validIds = new Set([
    ...currentTerminals.map((tab) => tab.id),
    ...currentEditors.map((tab) => tab.id),
    ...currentBrowsers.map((tab) => tab.id)
  ])
  for (const tab of latest.unifiedTabsByWorktree[worktreeId] ?? []) {
    if (usesUnifiedId(tab.contentType)) {
      validIds.add(tab.id)
    }
  }
  const base = (stored ?? []).filter((id) => validIds.has(id))
  const inBase = new Set(base)
  for (const id of validIds) {
    if (!inBase.has(id)) {
      base.push(id)
    }
  }
  const order = base.filter((id) => id !== terminalId)
  const previous = afterTabId ? previousVisibleTabId(latest, worktreeId, terminalId) : undefined
  const index = previous ? order.indexOf(previous) : -1
  order.splice(index < 0 ? order.length : index + 1, 0, terminalId)
  get().setTabBarOrder(worktreeId, order)
}
