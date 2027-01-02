import { pendingCreatedTab } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import type { TabSplitTarget } from '../../../slices/tabs/tabs-slice-contract'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { resolveWorktreeOperationRouteResult } from '@/lib/workspace/ownership/worktree-operation-route'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { workspaceEditorFiles } from '../../../slices/editor/tabs/workspace-editor-files'
import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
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

export async function openNewTerminalTabInWorkspace(
  get: AppStoreGet,
  worktreeId: string,
  groupId?: string,
  options: {
    split?: TabSplitTarget
    shell?: string
    command?: string
    /** Place the new tab after this unified tab in the target group. */
    afterTabId?: string
    /** Told once a terminal opened, so a refused one leaves the caller its command. */
    onOpened?: () => void
  } = {}
): Promise<void> {
  const { split, shell, command, afterTabId, onOpened } = options
  const state = get()
  if (workspaceMemberReason(state, worktreeId)) {
    return
  }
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
      const outcome = await createWebRuntimeSessionTerminal(
        {
          worktreeId,
          environmentId: runtimeEnvironmentId,
          targetGroupId: splitGroupId ?? groupId,
          shell,
          ...(command ? { command } : {}),
          ...(afterTabId ? { afterTabId } : {}),
          activate: true,
          selectWorktree: !split
        },
        { userAct: true }
      )
      if (outcome.status === 'created') {
        onOpened?.()
      }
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
    split || command || afterTabId
      ? {
          ...(split ? { split } : {}),
          ...(command ? { pendingStartup: { command } } : {}),
          ...(afterTabId ? { afterTabId } : {})
        }
      : undefined
  )
  // Main-first creation selects and focuses once main's frame draws the tab.
  if (!(get().tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === terminal.id)) {
    const pending = pendingCreatedTab(terminal.id)
    if (
      onOpened &&
      pending &&
      (await pending.settled) !== 'dropped' &&
      get().tabsByWorktree[worktreeId]?.some((tab) => tab.id === terminal.id)
    ) {
      onOpened()
    }
    return
  }
  onOpened?.()
  get().setActiveTab(terminal.id)
  get().setActiveTabType('terminal', worktreeId)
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
  const base = (stored ?? []).filter((id) => validIds.has(id))
  const inBase = new Set(base)
  for (const id of validIds) {
    if (!inBase.has(id)) {
      base.push(id)
    }
  }
  // Why: Cmd+J shares the titlebar-button creation path, so append the new terminal after mixed editor/browser tabs, not first.
  get().setTabBarOrder(worktreeId, [...base.filter((id) => id !== terminal.id), terminal.id])
  focusTerminalTabSurface(terminal.id)
}
