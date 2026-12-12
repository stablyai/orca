import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { ensureFolderWorkspaceInitialTerminal } from './initial-surface/folder-workspace-initial-terminal'
import { shouldAutoCreateInitialTerminal } from './initial-surface/initial-terminal'
import { signalWorkspaceActivation } from './workspace-activation-signal'
import { workspaceHasSleepingAgentSessions } from './worktree-agent-activation-gate'
import { gateAndReseedEmptyWorkspace } from './worktree-activation-gated-empty-reseed'
import { markVisited, readPreviousActive, recordShownTabFocus } from './worktree-activation-visit'
import {
  activationProvidesInitialSurface,
  activationSeedsUserDefaultSurface
} from './worktree-activation-surface-selection'
import type {
  FolderWorkspaceActivationOptions,
  WorkspaceActivationOutcome
} from './worktree-activation-outcome'
import {
  findFolderWorkspaceOwner,
  getRuntimeEnvironmentIdForFolderWorkspace
} from '../ownership/folder-workspace-runtime-owner'
import { notifyBlockedFolderWorkspacePath } from '../paths/folder-workspace-path-status'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import { blocksFolderWorkspaceActivation } from '../../../../../shared/folder-workspaces/folder-workspace-path-status'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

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
    if (!opts?.withoutAgentWake) {
      notifyBlockedFolderWorkspacePath(pathStatus, folderWorkspace.folderPath)
    }
    return { refused: { reason: 'path-blocked', failureNotified: !opts?.withoutAgentWake } }
  }

  const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
  signalWorkspaceActivation(opts?.withoutAgentWake ? workspaceKey : undefined)
  if (state.activeView !== 'terminal') {
    state.setActiveView('terminal')
  }

  const previousActive = readPreviousActive(state)
  if (opts?.withoutAgentWake) {
    state.setActiveWorktree(workspaceKey, opts.executionHostId, { skipActivationSpawn: true })
  } else {
    state.setActiveFolderWorkspace(folderWorkspaceId, opts?.executionHostId)
  }
  const providesInitialSurface = activationProvidesInitialSurface(opts)
  const seedUserDefaultSurface = activationSeedsUserDefaultSurface(opts)
  markVisited(state, workspaceKey, previousActive, opts?.executionHostId, opts?.navigationIntent)
  if (!state.isNavigatingHistory) {
    state.recordWorktreeVisit(workspaceKey)
  }
  // Why: same ordering as the worktree path — gate first, then resume only when not deferring.
  const shouldGateAgentActivation =
    !opts?.withoutAgentWake &&
    !opts?.startup &&
    !opts?.setup &&
    !opts?.backendStartupTerminalSpawned &&
    (workspaceHasSleepingAgentSessions(state, workspaceKey) ||
      (canInspectAgentActivationInventory() &&
        shouldAutoCreateInitialTerminal(
          state.reconcileWorktreeTabModel(workspaceKey).renderableTabCount
        )))
  if (shouldGateAgentActivation) {
    gateAndReseedEmptyWorkspace(workspaceKey, {
      callerProvidesSurface: opts?.providesInitialSurface === true,
      seedUserDefaultSurface,
      ...(opts?.executionHostId ? { executionHostId: opts.executionHostId } : {})
    })
  } else if (!opts?.withoutAgentWake) {
    resumeSleepingAgentSessionsForWorktree(workspaceKey)
  }
  const primaryTabId =
    opts?.withoutAgentWake || shouldGateAgentActivation
      ? null
      : ensureFolderWorkspaceInitialTerminal(
          folderWorkspace,
          opts?.startup,
          providesInitialSurface,
          {
            seedUserDefaultSurface,
            setup: opts?.setup,
            backendStartupTerminalSpawned: opts?.backendStartupTerminalSpawned
          }
        )

  if (opts?.showWorkspaceList) {
    state.setSidebarBody('workspaces')
  }
  if (opts?.revealInSidebar !== false) {
    state.revealWorktreeInSidebar(workspaceKey, {
      executionHostId:
        opts?.executionHostId ?? getFolderWorkspaceHostId(folderWorkspace, state.projectGroups),
      ...(opts?.sidebarRevealBehavior ? { behavior: opts.sidebarRevealBehavior } : {})
    })
  }

  if (
    !opts?.withoutAgentWake &&
    opts?.providesInitialSurface !== true &&
    !opts?.backendStartupTerminalSpawned
  ) {
    ensureWebRuntimeWorktreeTerminalAfterWake(workspaceKey, {
      runtimeEnvironmentId,
      startup: opts?.startup,
      agent: opts?.agent
    })
  }
  if (!opts?.withoutAgentWake) {
    recordShownTabFocus(useAppStore.getState(), workspaceKey)
  }

  return { opened: { primaryTabId } }
}
