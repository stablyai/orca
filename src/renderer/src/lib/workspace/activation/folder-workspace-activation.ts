import { projectFilterForFolderReveal } from '@/components/sidebar/worktree-list/controls/project-filter-reveal'
import { useAppStore } from '@/store/index'
import { workspaceHasSleepingAgentSessions } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'
import { shouldAutoCreateInitialTerminal } from '@/lib/workspace/activation/initial-surface/initial-terminal'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { notifyBlockedFolderWorkspacePath } from '../paths/folder-workspace-path-status'
import { blocksFolderWorkspaceActivation } from '../../../../../shared/folder-workspaces/folder-workspace-path-status'
import {
  findFolderWorkspaceOwner,
  getRuntimeEnvironmentIdForFolderWorkspace
} from '../ownership/folder-workspace-runtime-owner'
import '../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { ensureFolderWorkspaceInitialTerminal } from '@/lib/workspace/activation/initial-surface/folder-workspace-initial-terminal'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import {
  activationProvidesInitialSurface,
  activationSeedsUserDefaultSurface
} from './worktree-activation-surface-selection'
import { gateAndReseedEmptyWorkspace } from './worktree-activation-gated-empty-reseed'
import { markVisited, readPreviousActive, recordShownTabFocus } from './worktree-activation-visit'
import { noteUserWorkspaceOpen } from './workspace-switch-user-act'
import { signalWorkspaceActivation } from './workspace-activation-signal'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type {
  FolderWorkspaceActivationOptions,
  WorkspaceActivationOutcome
} from '@/lib/workspace/activation/worktree-activation-outcome'

const canInspectAgentActivationInventory = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.api?.runtime?.call === 'function' &&
  typeof window.api?.pty?.listSessions === 'function'

export function activateAndRevealFolderWorkspaceWithOutcome(
  folderWorkspaceId: string,
  opts?: FolderWorkspaceActivationOptions
): WorkspaceActivationOutcome {
  const state = useAppStore.getState()
  const folderWorkspaceOwner = findFolderWorkspaceOwner(
    state,
    folderWorkspaceId,
    opts?.executionHostId
  )
  const folderWorkspace = selectFolderWorkspaces(state).find(
    (workspace) => workspace === folderWorkspaceOwner
  )
  if (!folderWorkspace) {
    return { refused: { reason: 'workspace-missing', failureNotified: false } }
  }
  const folderWorkspaceHostId =
    opts?.executionHostId ?? getFolderWorkspaceHostId(folderWorkspace, state.projectGroups)
  const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
  const runtimeEnvironmentId =
    opts && 'runtimeEnvironmentId' in opts
      ? (opts.runtimeEnvironmentId ?? null)
      : getRuntimeEnvironmentIdForFolderWorkspace(state, folderWorkspaceId, opts?.executionHostId)
  const pathStatus = state.getFreshFolderWorkspacePathStatus(
    {
      scope: 'folder-workspace',
      folderWorkspaceId
    },
    { runtimeEnvironmentId }
  )
  if (blocksFolderWorkspaceActivation(pathStatus)) {
    notifyBlockedFolderWorkspacePath(pathStatus, folderWorkspace.folderPath)
    return { refused: { reason: 'path-blocked', failureNotified: true } }
  }

  const previousActive = readPreviousActive(state)
  const isPlainAlreadyActiveFolder =
    !opts?.startup &&
    !opts?.setup &&
    !opts?.backendStartupTerminalSpawned &&
    state.activeWorktreeId === workspaceKey &&
    state.activeWorkspaceExecutionHostId === (opts?.executionHostId ?? null) &&
    state.activeView === 'terminal'
  if (
    state.setActiveFolderWorkspace(
      folderWorkspaceId,
      opts?.executionHostId,
      opts?.fromOwnerRouting ? { fromOwnerRouting: true } : undefined
    ) === false
  ) {
    return { refused: { reason: 'owned-by-other-window', failureNotified: true } }
  }
  signalWorkspaceActivation()
  if (state.activeView !== 'terminal') {
    state.setActiveView('terminal')
  }

  const providesInitialSurface = activationProvidesInitialSurface(opts)
  const seedUserDefaultSurface = activationSeedsUserDefaultSurface(opts)
  if (isPlainAlreadyActiveFolder) {
    noteUserWorkspaceOpen(workspaceKey, opts?.navigationIntent)
  } else {
    markVisited(state, workspaceKey, previousActive, opts?.executionHostId, opts?.navigationIntent)
    if (!state.isNavigatingHistory) {
      state.recordWorktreeVisit(workspaceKey)
    }
  }
  // Why: same ordering as the worktree path — gate first, then resume only when not deferring.
  const shouldGateAgentActivation =
    !opts?.startup &&
    !opts?.setup &&
    !opts?.backendStartupTerminalSpawned &&
    (workspaceHasSleepingAgentSessions(state, workspaceKey) ||
      (canInspectAgentActivationInventory() &&
        shouldAutoCreateInitialTerminal(
          state.reconcileWorktreeTabModel(workspaceKey).renderableTabCount
        )))
  if (!shouldGateAgentActivation) {
    resumeSleepingAgentSessionsForWorktree(workspaceKey)
  } else {
    gateAndReseedEmptyWorkspace(workspaceKey, {
      callerProvidesSurface: opts?.providesInitialSurface === true,
      seedUserDefaultSurface,
      ...(opts?.executionHostId ? { executionHostId: opts.executionHostId } : {})
    })
  }
  const primaryTabId = shouldGateAgentActivation
    ? null
    : ensureFolderWorkspaceInitialTerminal(folderWorkspace, opts?.startup, providesInitialSurface, {
        seedUserDefaultSurface,
        setup: opts?.setup,
        backendStartupTerminalSpawned: opts?.backendStartupTerminalSpawned
      })

  if (opts?.showWorkspaceList) {
    state.setSidebarBody('workspaces')
  }
  const current = useAppStore.getState()
  if (opts?.revealInSidebar !== false && current.sidebarBody !== 'agents') {
    const next = projectFilterForFolderReveal(
      current,
      folderWorkspace.projectGroupId,
      folderWorkspaceHostId
    )
    // A passive activation must not reset a project selection.
    const adjust = opts?.clearSidebarFilters ?? opts?.navigationIntent === 'user-open'
    if (!next || adjust) {
      if (next) {
        current.setFilterRepoIds(next)
      }
      current.revealWorktreeInSidebar(workspaceKey, {
        executionHostId: folderWorkspaceHostId,
        ...(opts?.sidebarRevealBehavior ? { behavior: opts.sidebarRevealBehavior } : {})
      })
    }
  }

  if (opts?.providesInitialSurface !== true && !opts?.backendStartupTerminalSpawned) {
    ensureWebRuntimeWorktreeTerminalAfterWake(workspaceKey, {
      runtimeEnvironmentId,
      startup: opts?.startup,
      agent: opts?.agent
    })
  }
  recordShownTabFocus(useAppStore.getState(), workspaceKey, isPlainAlreadyActiveFolder)

  return { opened: { primaryTabId } }
}
