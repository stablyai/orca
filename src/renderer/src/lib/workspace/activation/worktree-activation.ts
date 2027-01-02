import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { signalWorkspaceActivation } from './workspace-activation-signal'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../ownership/worktree-runtime-owner'
import { noteUserWorkspaceOpen } from './workspace-switch-user-act'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { useAppStore } from '@/store/index'
import { activateWebRuntimeSessionWorktree } from '@/runtime/web-session-tabs-sync/actions/web-runtime-worktree-activation'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { registerWorktreeActivation } from '@/lib/workspace/activation/worktree-activation-nav-registration'
import { workspaceHasSleepingAgentSessions } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'
import { shouldAutoCreateInitialTerminal } from '@/lib/workspace/activation/initial-surface/initial-terminal'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { ensureWorktreeHasInitialTerminal } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '@/runtime/hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import { applyWorktreeNavViewEntry } from '@/lib/workspace/activation/worktree-nav-view-history-replay'
import {
  activationProvidesInitialSurface,
  activationSeedsUserDefaultSurface,
  type WorktreeActivationOptions
} from './worktree-activation-surface-selection'
import { gateAndReseedEmptyWorkspace } from './worktree-activation-gated-empty-reseed'
import {
  isWorktreeInHiddenProject,
  liftSidebarFiltersHidingWorktree
} from './worktree-activation-sidebar-filters'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { openFloatingWorkspace } from './worktree-activation-floating'
import { findPendingWorktreeCreationId } from '../creation/pending-worktree-creation'
import { buildActivationStateTransition, recordShownTabFocus } from './worktree-activation-visit'
import { activateAndRevealFolderWorkspaceWithOutcome } from './folder-workspace-activation'
import { structuredChatTabForWorktreeActivation } from './structured-chat-activation-surface'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { beginWorkspaceOpen } from '@/diagnostics/telemetry/open-timing'

import {
  workspaceActivationResult,
  type WorkspaceActivationOutcome,
  type WorkspaceRevealOptions
} from '@/lib/workspace/activation/worktree-activation-outcome'

export { activateAndRevealFolderWorkspaceWithOutcome }

const canInspectAgentActivationInventory = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.api?.runtime?.call === 'function' &&
  typeof window.api?.pty?.listSessions === 'function'

export function activateAndRevealWorktreeWithOutcome(
  worktreeId: string,
  opts?: WorktreeActivationOptions
): WorkspaceActivationOutcome {
  if (isFloatingWorkspaceId(worktreeId)) {
    return openFloatingWorkspace(useAppStore.getState())
  }
  const finishTiming = beginWorkspaceOpen(worktreeId, opts?.executionHostId, opts?.navigationIntent)
  const outcome = activateAndRevealWorktreeInternal(worktreeId, opts)
  finishTiming?.(outcome)
  return outcome
}

type StoreState = ReturnType<typeof useAppStore.getState>
type KnownWorktree = NonNullable<ReturnType<StoreState['getKnownWorktreeById']>>

const activationHasLaunchWork = (opts?: WorktreeActivationOptions): boolean =>
  Boolean(opts?.startup || opts?.setup || opts?.defaultTabs || opts?.issueCommand)

/** A running chat opens an untouched workspace only when the caller brings nothing of its own. */
function openingStructuredChatTab(
  state: StoreState,
  worktree: KnownWorktree,
  opts?: WorktreeActivationOptions
) {
  const callerBringsSurface =
    activationProvidesInitialSurface(opts) ||
    activationHasLaunchWork(opts) ||
    opts?.initialCwd ||
    opts?.backendStartupTerminalSpawned ||
    opts?.createNewTerminalForStartup === true ||
    opts?.agent !== undefined
  return callerBringsSurface ? null : structuredChatTabForWorktreeActivation(state, worktree)
}

/** Late structured inventory can otherwise authorize a shell beside a pending chat (STA-1111). */
function mustCheckForAgentsBeforeSeeding(state: StoreState, worktreeId: string): boolean {
  return (
    workspaceHasSleepingAgentSessions(state, worktreeId) ||
    (canInspectAgentActivationInventory() &&
      shouldAutoCreateInitialTerminal(
        state.reconcileWorktreeTabModel(worktreeId).renderableTabCount
      ))
  )
}

function seedInitialTerminal(
  worktreeId: string,
  surface: { provided: boolean; seedUserDefault: boolean },
  opts: WorktreeActivationOptions = {}
): string | null {
  const primaryTabId = ensureWorktreeHasInitialTerminal(
    useAppStore.getState(),
    worktreeId,
    opts.startup,
    opts.setup,
    opts.issueCommand,
    opts.defaultTabs,
    {
      ...(opts.worktreeCreationId ? { worktreeCreationId: opts.worktreeCreationId } : {}),
      ...(opts.backendStartupTerminalSpawned ? { backendStartupTerminalSpawned: true } : {}),
      ...(opts.createNewTerminalForStartup ? { createNewTerminalForStartup: true } : {}),
      ...(surface.provided ? { callerProvidesSurface: true } : {}),
      ...(surface.seedUserDefault ? { seedUserDefaultSurface: true } : {}),
      ...(opts.initialCwd ? { initialCwd: opts.initialCwd } : {}),
      ...(opts.executionHostId ? { executionHostId: opts.executionHostId } : {}),
      reseedEmptiedWorkspace: !surface.provided
    }
  )
  if (primaryTabId && opts.initialCwd) {
    useAppStore.getState().queueTabInitialCwd(primaryTabId, opts.initialCwd)
  }
  return primaryTabId
}

function revealInWorkspaceList(
  state: StoreState,
  worktree: KnownWorktree,
  worktreeId: string,
  opts: WorktreeActivationOptions = {}
): void {
  if (opts.showWorkspaceList) {
    state.setSidebarBody('workspaces')
  }
  // No sidebar card to reveal; lifting filters for it would only discard the user's.
  if (isWorktreeInHiddenProject(worktree)) {
    return
  }
  if (opts.clearSidebarFilters !== false) {
    liftSidebarFiltersHidingWorktree(worktree)
  }
  if (opts.revealInSidebar === false) {
    return
  }
  if (opts.sidebarRevealBehavior || opts.executionHostId || opts.clearSidebarFilters === false) {
    state.revealWorktreeInSidebar(worktreeId, {
      ...(opts.clearSidebarFilters === false ? { clearSidebarFilters: false } : {}),
      ...(opts.sidebarRevealBehavior ? { behavior: opts.sidebarRevealBehavior } : {}),
      ...(opts.executionHostId ? { executionHostId: opts.executionHostId } : {}),
      ...(opts.keepFolds ? { keepFolds: true } : {})
    })
  } else {
    state.revealWorktreeInSidebar(worktreeId)
  }
}

/** Why: a checkout published mid-create shows its creation progress until that creation hands off. */
function findCreationCoveringWorktree(
  state: StoreState,
  worktreeId: string,
  opts?: WorktreeActivationOptions
): string | null {
  const creationId = findPendingWorktreeCreationId(state.pendingWorktreeCreations, worktreeId)
  if (!creationId || opts?.worktreeCreationId === creationId) {
    return null
  }
  const { workspaceCreated, chatInputHandedOff } = state.pendingWorktreeCreations[creationId]
  // A chat may be waiting for Setup, which can need an answer in its terminal.
  const setupCanBeOpened =
    workspaceCreated && !chatInputHandedOff && Boolean(state.tabsByWorktree[worktreeId]?.length)
  return setupCanBeOpened ? null : creationId
}

function activateAndRevealWorktreeInternal(
  worktreeId: string,
  opts?: WorktreeActivationOptions
): WorkspaceActivationOutcome {
  const state = useAppStore.getState()
  const wt = state.getKnownWorktreeById(worktreeId, opts?.executionHostId)
  if (!wt || isWorktreeRetiredByRemoval(wt)) {
    return { refused: { reason: 'workspace-missing', failureNotified: false } }
  }
  const pendingCreationId = findCreationCoveringWorktree(state, wt.id, opts)
  if (pendingCreationId) {
    signalWorkspaceActivation(null)
    if (!isAutomaticWorkspaceOpen()) {
      state.leaveStartPage()
    }
    state.setActivePendingWorktreeCreation(pendingCreationId)
    state.updatePendingWorktreeCreation(pendingCreationId, { loaderVisible: true })
    state.setActiveView('terminal')
    return { opened: { primaryTabId: null } }
  }
  const hasActivationWork = activationHasLaunchWork(opts)
  const structuredChatTab = openingStructuredChatTab(state, wt, opts)
  const providesInitialSurface =
    activationProvidesInitialSurface(opts) || structuredChatTab !== null
  const seedUserDefaultSurface =
    activationSeedsUserDefaultSurface(opts) && structuredChatTab === null
  // Why: a plain reselect should still reveal the sidebar row but must not restamp focus recency or wake persistence.
  const isPlainAlreadyActiveTerminal =
    !hasActivationWork &&
    state.activeRepoId === wt.repoId &&
    state.activeWorktreeId === worktreeId &&
    state.activeWorkspaceExecutionHostId === (opts?.executionHostId ?? null) &&
    state.activeView === 'terminal' &&
    !selectStartPageShown(state)

  const activated = state.setActiveWorktree(worktreeId, opts?.executionHostId, {
    ...buildActivationStateTransition(state, worktreeId, {
      repoId: wt.repoId,
      // Why: Cmd+J focus recency; a plain reselect must not restamp it.
      stampsVisit: !isPlainAlreadyActiveTerminal,
      nextHostId: opts?.executionHostId ?? null,
      ...(structuredChatTab ? { preferredActiveUnifiedTabId: structuredChatTab.id } : {})
    }),
    ...(opts?.fromOwnerRouting ? { fromOwnerRouting: true } : {})
  })
  if (activated === false) {
    return { refused: { reason: 'owned-by-other-window', failureNotified: true } }
  }
  signalWorkspaceActivation(worktreeId)
  if (state.activeView !== 'terminal') {
    state.setActiveView('terminal')
  }
  noteUserWorkspaceOpen(worktreeId, opts?.navigationIntent)
  const postActivationState = useAppStore.getState()
  const ownerRuntimeEnvironmentId =
    opts && 'runtimeEnvironmentId' in opts
      ? (opts.runtimeEnvironmentId ?? null)
      : runtimeEnvironmentIdOrLocalUnlessTwin(postActivationState, wt.id)
  if (opts?.notifyHostRuntime !== false && isWebRuntimeSessionActive(ownerRuntimeEnvironmentId)) {
    // Why: paired web clients own only local selection, so the desktop host publishes session surfaces without treating it as a nav command.
    void activateWebRuntimeSessionWorktree({
      worktreeId,
      environmentId: ownerRuntimeEnvironmentId
    })
  }

  // Decide gate before resuming: resume consumes sleeping evidence.
  const shouldGateAgentActivation =
    !hasActivationWork && mustCheckForAgentsBeforeSeeding(postActivationState, worktreeId)
  if (!shouldGateAgentActivation) {
    // Resume preserved provider sessions before shell seeding; synchronous tab creation prevents an extra bare shell.
    resumeSleepingAgentSessionsForWorktree(worktreeId)
  } else {
    gateAndReseedEmptyWorkspace(worktreeId, {
      callerProvidesSurface: opts?.providesInitialSurface === true || structuredChatTab !== null,
      seedUserDefaultSurface,
      ...(opts?.initialCwd ? { initialCwd: opts.initialCwd } : {}),
      ...(opts?.executionHostId ? { executionHostId: opts.executionHostId } : {})
    })
  }

  const primaryTabId =
    shouldGateAgentActivation || (providesInitialSurface && !hasActivationWork)
      ? null
      : seedInitialTerminal(
          worktreeId,
          { provided: providesInitialSurface, seedUserDefault: seedUserDefaultSurface },
          opts
        )
  if (structuredChatTab) {
    activateStructuredAgentSessionTab({ worktreeId, tabId: structuredChatTab.id })
  }

  revealInWorkspaceList(state, wt, worktreeId, opts)

  const startupAccepted =
    opts?.notifyHostRuntime !== false &&
    !opts?.backendStartupTerminalSpawned &&
    opts?.providesInitialSurface !== true &&
    structuredChatTab === null &&
    ensureWebRuntimeWorktreeTerminalAfterWake(worktreeId, {
      ...(opts && 'runtimeEnvironmentId' in opts
        ? { runtimeEnvironmentId: ownerRuntimeEnvironmentId }
        : {}),
      startup: opts?.startup,
      agent: isTuiAgent(opts?.agent) ? opts?.agent : null
    })
  recordShownTabFocus(useAppStore.getState(), worktreeId, isPlainAlreadyActiveTerminal)

  return { opened: { primaryTabId, ...(startupAccepted ? { startupAccepted } : {}) } }
}

/** Dispatch sidebar IDs through folder/worktree entry points; folder routing enforces missing/unmounted/disconnected path guards (#10716). */
export function activateAndRevealWorkspaceWithOutcome(
  workspaceId: string,
  opts?: WorkspaceRevealOptions
): WorkspaceActivationOutcome {
  const workspaceScope = parseWorkspaceKey(workspaceId)
  if (workspaceScope?.type !== 'folder') {
    return activateAndRevealWorktreeWithOutcome(workspaceId, opts)
  }
  return activateAndRevealFolderWorkspaceWithOutcome(workspaceScope.folderWorkspaceId, opts)
}

export function activateAndRevealFolderWorkspace(
  ...args: Parameters<typeof activateAndRevealFolderWorkspaceWithOutcome>
) {
  return workspaceActivationResult(activateAndRevealFolderWorkspaceWithOutcome(...args))
}

export function activateAndRevealWorktree(
  ...args: Parameters<typeof activateAndRevealWorktreeWithOutcome>
) {
  return workspaceActivationResult(activateAndRevealWorktreeWithOutcome(...args))
}

export function activateAndRevealWorkspace(
  ...args: Parameters<typeof activateAndRevealWorkspaceWithOutcome>
) {
  return workspaceActivationResult(activateAndRevealWorkspaceWithOutcome(...args))
}

// Register here to avoid the @/store nav-history → activation import cycle.
registerWorktreeActivation(activateAndRevealWorkspace, applyWorktreeNavViewEntry)
