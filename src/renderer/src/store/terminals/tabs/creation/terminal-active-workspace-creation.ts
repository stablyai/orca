import { pendingCreatedTab } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import type { TabSplitTarget } from '../../../slices/tabs/tabs-slice-contract'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { resolveWorktreeOperationRouteResult } from '@/lib/workspace/ownership/worktree-operation-route'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { workspaceEditorFiles } from '../../../slices/editor/tabs/workspace-editor-files'
import { openTerminalWithExternalPreference } from './external-terminal-open'
import type { TerminalSlice } from '../../terminal-state'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createActiveWorkspaceTerminalActions(
  _set: AppStoreSet,
  get: AppStoreGet
): Pick<TerminalSlice, 'openNewTerminalTabInActiveWorkspace'> {
  return {
    openNewTerminalTabInActiveWorkspace: async (groupId, options) => {
      const worktreeId = get().activeWorktreeId
      if (worktreeId) {
        await openNewTerminalTabInWorkspace(get, worktreeId, groupId, options)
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
    allowExternalTerminal?: boolean
    command?: string
    /** Told once a terminal opened, so a refused one leaves the caller its command. */
    onOpened?: () => void
  } = {}
): Promise<void> {
  const { split, shell, command, onOpened, allowExternalTerminal } = options
  const state = get()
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
  const openLocalTerminalTab = (targetGroupId: string | undefined, activate: boolean) => {
    const terminal = get().createTab(worktreeId, targetGroupId, shell, {
      split,
      activate,
      ...(command ? { pendingStartup: { command } } : {})
    })
    if (!activate) {
      return undefined
    }
    // Main-first creation selects and focuses once main's frame draws the tab.
    if (!get().tabsByWorktree[worktreeId]?.some((tab) => tab.id === terminal.id)) {
      return pendingCreatedTab(terminal.id)
    }
    onOpened?.()
    selectLocalTerminalTab(get, worktreeId, terminal.id)
    return undefined
  }
  if (allowExternalTerminal && !split && !shell && !command && !onOpened) {
    return openTerminalWithExternalPreference(get, worktreeId, groupId, openLocalTerminalTab)
  }
  const pending = openLocalTerminalTab(groupId, true)
  if (
    onOpened &&
    pending &&
    (await pending.settled) !== 'dropped' &&
    get().tabsByWorktree[worktreeId]?.some((tab) => tab.id === pending.tabId)
  ) {
    onOpened()
  }
}

function selectLocalTerminalTab(get: AppStoreGet, worktreeId: string, terminalId: string): void {
  get().setActiveTab(terminalId)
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
  get().setTabBarOrder(worktreeId, [...base.filter((id) => id !== terminalId), terminalId])
  focusTerminalTabSurface(terminalId)
}
