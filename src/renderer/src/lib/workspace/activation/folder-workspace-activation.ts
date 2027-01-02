import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { useAppStore } from '@/store/index'
import { workspaceHasSleepingAgentSessions } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'
import { shouldAutoCreateInitialTerminal } from '@/lib/workspace/activation/initial-surface/initial-terminal'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { notifyBlockedFolderWorkspacePath } from '../paths/folder-workspace-path-status'
import { blocksFolderWorkspaceActivation } from '#shared/folder-workspaces/folder-workspace-path-status'
import {
  findFolderWorkspaceOwner,
  getRuntimeEnvironmentIdForFolderWorkspace
} from '../ownership/folder-workspace-runtime-owner'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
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
import { structuredChatTabForWorktreeActivation } from './structured-chat-activation-surface'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { beginWorkspaceOpen } from '@/diagnostics/telemetry/open-timing'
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
  const finishTiming = beginWorkspaceOpen(
    folderWorkspaceKey(folderWorkspaceId),
    opts?.executionHostId,
    opts?.navigationIntent
  )
  const outcome = activateAndRevealFolderWorkspaceInternal(folderWorkspaceId, opts)
  finishTiming?.(outcome)
  return outcome
}

function activateAndRevealFolderWorkspaceInternal(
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

  const hasActivationWork = Boolean(opts?.startup || opts?.setup)
  const structuredChatTab =
    !activationProvidesInitialSurface(opts) &&
    !hasActivationWork &&
    !opts?.backendStartupTerminalSpawned &&
    opts?.agent === undefined
      ? structuredChatTabForWorktreeActivation(state, {
          id: workspaceKey,
          hostId: folderWorkspaceHostId
        })
      : null
  const providesInitialSurface =
    activationProvidesInitialSurface(opts) || structuredChatTab !== null
  // Revisiting an emptied "No project" folder must not auto-start a default chat of another agent (#95675).
  const seedUserDefaultSurface =
    activationSeedsUserDefaultSurface(opts) &&
    structuredChatTab === null &&
    !isThreadHomeRequestOrGroup(folderWorkspace.projectGroupId)
  const previousActive = readPreviousActive(state)
  const isPlainAlreadyActiveFolder =
    !hasActivationWork &&
    !opts?.backendStartupTerminalSpawned &&
    state.activeWorktreeId === workspaceKey &&
    state.activeWorkspaceExecutionHostId === (opts?.executionHostId ?? null) &&
    state.activeView === 'terminal' &&
    !selectStartPageShown(state)
  if (
    state.setActiveFolderWorkspace(folderWorkspaceId, opts?.executionHostId, {
      ...(structuredChatTab
        ? {
            stateTransition: () => ({
              activate: true,
              preferredActiveUnifiedTabId: structuredChatTab.id,
              patch: {}
            })
          }
        : {}),
      ...(opts?.fromOwnerRouting ? { fromOwnerRouting: true } : {})
    }) === false
  ) {
    return { refused: { reason: 'owned-by-other-window', failureNotified: true } }
  }
  signalWorkspaceActivation(workspaceKey)
  if (state.activeView !== 'terminal') {
    state.setActiveView('terminal')
  }

  if (isPlainAlreadyActiveFolder) {
    noteUserWorkspaceOpen(workspaceKey, opts?.navigationIntent)
  } else {
    markVisited(state, workspaceKey, previousActive, opts?.executionHostId, opts?.navigationIntent)
    if (!state.isNavigatingHistory) {
      state.recordWorktreeVisit(workspaceKey, opts?.executionHostId)
    }
  }
  // Why: same ordering as the worktree path — gate first, then resume only when not deferring.
  const shouldGateAgentActivation =
    !hasActivationWork &&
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
      callerProvidesSurface: opts?.providesInitialSurface === true || structuredChatTab !== null,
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
  if (structuredChatTab) {
    activateStructuredAgentSessionTab({ worktreeId: workspaceKey, tabId: structuredChatTab.id })
  }

  if (opts?.showWorkspaceList) {
    state.setSidebarBody('workspaces')
  }
  if (opts?.revealInSidebar !== false) {
    state.revealWorktreeInSidebar(workspaceKey, {
      executionHostId: folderWorkspaceHostId,
      ...(opts?.keepFolds ? { keepFolds: true } : {}),
      ...(opts?.sidebarRevealBehavior ? { behavior: opts.sidebarRevealBehavior } : {})
    })
  }

  if (
    opts?.providesInitialSurface !== true &&
    !opts?.backendStartupTerminalSpawned &&
    structuredChatTab === null
  ) {
    ensureWebRuntimeWorktreeTerminalAfterWake(workspaceKey, {
      runtimeEnvironmentId,
      startup: opts?.startup,
      agent: isTuiAgent(opts?.agent) ? opts?.agent : null
    })
  }
  recordShownTabFocus(useAppStore.getState(), workspaceKey, isPlainAlreadyActiveFolder)

  return { opened: { primaryTabId } }
}
