import type { TabSplitTarget } from '../../../slices/tabs/tabs-slice-contract'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { resolveWorktreeOperationRouteResult } from '@/lib/workspace/ownership/worktree-operation-route'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { workspaceEditorFiles } from '../../../slices/editor/tabs/workspace-editor-files'
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from '../../terminal-state'
import { resolveTerminalCreatedShell } from './terminal-created-shell'
import { translate } from '@/i18n/i18n'

export function createActiveWorkspaceTerminalActions(
  _set: TerminalStoreSet,
  get: TerminalStoreGet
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
  get: TerminalStoreGet,
  worktreeId: string,
  groupId?: string,
  split?: TabSplitTarget,
  startup?: {
    command: string
    shell?: string
    env: Record<string, string>
    cwd: string
    environmentId: string | null
  }
): Promise<void> {
  const state = get()
  const workspaceScope = parseWorkspaceKey(worktreeId)
  const worktreeRoute =
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID || workspaceScope?.type === 'folder'
      ? null
      : resolveWorktreeOperationRouteResult(state, worktreeId)
  if (worktreeRoute && worktreeRoute.kind !== 'resolved') {
    if (startup) {
      throw new Error(
        translate(
          'components.native-chat.commandHostUnavailable',
          'The chat workspace is unavailable.'
        )
      )
    }
    return
  }
  const runtimeEnvironmentId =
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID
      ? null
      : worktreeRoute
        ? worktreeRoute.route.runtimeEnvironmentId
        : runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  if (startup && startup.environmentId !== runtimeEnvironmentId) {
    throw new Error(
      translate(
        'components.native-chat.commandHostUnavailable',
        'The chat workspace is unavailable.'
      )
    )
  }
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
          ...(startup && {
            command: startup.command,
            env: startup.env,
            shell: startup.shell,
            requireSelectedShell: Boolean(startup.shell),
            cwd: startup.cwd,
            viewMode: 'terminal'
          }),
          targetGroupId: splitGroupId ?? groupId,
          activate: true,
          selectWorktree: !split && !startup
        },
        { userAct: true, notifyFailure: startup ? 'all' : undefined }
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
  if (
    startup?.shell &&
    resolveTerminalCreatedShell(state, worktreeId, startup.shell, undefined, undefined)
      .createdShellOverride !== startup.shell
  ) {
    throw new Error(
      translate(
        'components.native-chat.commandShellUnavailable',
        'This host cannot open the requested shell.'
      )
    )
  }
  const terminal = get().createTab(worktreeId, groupId, startup?.shell, {
    ...(split && { split }),
    ...(startup && {
      initialCwd: startup.cwd,
      viewMode: 'terminal',
      pendingStartup: { command: startup.command, env: startup.env }
    })
  })
  // Switch point: main-first split creation selects and focuses once main's frame draws the tab.
  if (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    split &&
    !(get().tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === terminal.id)
  ) {
    return
  }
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
